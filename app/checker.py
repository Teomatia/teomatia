import json
import logging
import re

from app.arithmetic_check import check_names, format_value
from app.placeholders import defined_names
from app.provider import completion_limits, log_usage, response_problem

# A separate, focused call that writes the conditions a lesson's solution must satisfy, as GeoGebra checks:
# the limits of the exercise and the definition of what it asks for (an inscribed circle is tangent to every
# side), which a wrong method breaks even when its numbers look plausible. The generator often skips its own
# rule 11 (CHECK YOUR CONDITIONS) or never notices that its solution breaks a condition; a reviewer with only
# that task, that did not choose the solution, is more reliable.
# The server evaluates the checks over plain arithmetic (app/arithmetic_check.py) and the generation is retried
# when one is false. The ones that measure objects (Distance, Radius...) only GeoGebra can compute: the browser
# evaluates them, and a false one triggers one correction round (build_repair_note, /api/run with "repair").

logger = logging.getLogger('TeomatiaChecker')

CHECKER_MAX_TOKENS = 1500  # one check per side or vertex of a polygon adds up; only the tokens generated are paid
CHECKER_REASONING_BUDGET = 1500  # only for models that reason (app/provider.py)
MAX_CHECK_COMMANDS = 30
MAX_COMMAND_CHARS = 200
_AUX_RE = re.compile(r'^\s*(aux[A-Za-z0-9]*)\s*=\s*[^=].*$')
_CHECK_RE = re.compile(r'^\s*(check[A-Za-z0-9]*)\s*=\s*.+$')
# An equality check is almost always the lesson's own formula restated ("timeStation1 == 3 + 2"), which is
# always true and tests nothing. "Equals zero" is written abs(...) < 0.001 instead, which is kept.
_EQUALITY_RE = re.compile(r'==|≟')

CHECKER_PROMPT = """You are the reviewer of a math lesson written as GeoGebra commands. You receive the exercise, the lesson's answers and its commands. Do NOT solve the exercise yourself and do NOT recompute the lesson: test THE SOLUTION THE LESSON PRESENTS against the LIMITS of the exercise and against the DEFINITION of what the exercise asks for, so that a computer can find out whether it breaks one.

Work in two parts:
1. "limits": first list in words every condition the solution must meet, with its value. There are two kinds:
   - The LIMITS the exercise states or implies. For example: "the time of each station is at most the takt time (4 min)", "the hours used are at most the 240 available", "quantities are not negative", "a probability is between 0 and 1", "the optimum satisfies every constraint".
   - The DEFINITION of each object or result the exercise asks for: the property any correct answer has, whatever method computed it. For example: "the inscribed circle is tangent to every side: the distance from its centre to each side equals its radius", "the ladder is 5 m long", "the perpendicular makes 90° with the given line", "a root makes its function 0", "the midpoint is at the same distance from both ends". A wrong method usually breaks the definition even when its numbers look plausible.
2. "checks": then write one check per condition and per element it applies to (one per station, one per resource, one per side...): `checkName = <a value of the lesson's solution> <= <the limit>`, or with >=, < or >. A definition is written `checkName = abs(<the value of the lesson's object> - <what the definition or the exercise's data requires>) < 0.001`. To measure the lesson's objects you may use these GeoGebra commands on them: Distance, Length, Radius, Center, Angle, Area, Perimeter, Slope, Vertex, Segment, Midpoint. The sides of a polygon `poly1` with n vertices are `Segment(Vertex(poly1, k), Vertex(poly1, k + 1))` and, the last one, `Segment(Vertex(poly1, n), Vertex(poly1, 1))`. Compare an angle through its cosine, which does not depend on the direction GeoGebra measures it in: `abs(cos(Angle(A, B, C)) - cos(90°)) < 0.001`. Never type a number you worked out yourself: it may be wrong or rounded, and a check built on it would call a correct lesson wrong. Every number in a check comes from the exercise or from the lesson's commands (apart from 0, 1, 2, 90°, 180°, 360°, 100 and the tolerance); to test a result, measure it on the board with a GeoGebra command instead, e.g. `checkDistance = abs(Distance(P, line1) - distanceValue) < 0.001`. If the exercise's own data are rounded (an angle given as 36.87°), use 0.01 instead of 0.001. When the lesson does not name a value you need (for example the time of a station it only describes in a text), first define it as `auxName = <arithmetic with the exercise's data>`, following exactly the lesson's own grouping or choice.

A FALSE ALARM IS WORSE THAN NO CHECK (CRITICAL): a check that comes out false tells the student that the lesson is wrong. Write only conditions that EVERY correct solution meets. When a condition depends on how the exercise is read (which side is the base, whether a radius goes to the vertices or to the sides, which vertex comes first), test the reading the lesson chose or leave it out. Never test what the exercise leaves free: where labels go, colours, the order or naming of vertices, where the drawing is placed.

SIMULATIONS AND GAMES: the student moves the sliders, so never test anything that depends on where a slider is (whether a shot hits the target, where a moving object is, a game state such as `hitTarget`). Test only definitions that hold for every position of the sliders.

FORBIDDEN:
- Restating a formula of the lesson: `checkTime1 = timeStation1 == 3 + 2` or `checkTakt = taktTime == 480 / 120` tests nothing, because the lesson already computes it that way. A check always compares a value of the solution with a LIMIT or a DEFINITION taken from the exercise, never with the lesson's own formula.
- `==`: for a condition such as "makes the function 0" write `abs(funcF(root1)) < 0.001`.
- Solving the exercise yourself and checking your own solution instead of the lesson's.

Use ONLY the names the lesson's commands define, your own aux names, numbers from the exercise and the GeoGebra commands above. camelCase names, no underscores, explicit `*` for multiplication. Functions you may use: sqrt, abs, round, floor, ceil, sin, cos, tan, and the lesson's own objects and functions (e.g. funcF(root1)).

Return ONLY a JSON object: {"limits": ["..."], "checks": ["..."]}. If the exercise has no condition to test, return {"limits": [], "checks": []}.

Example 1. Exercise: takt time 6 min, tasks in order of 4, 3, 4 and 1 min. Lesson: taktTime = 6, texts "Station 1: tasks 1 and 2", "Station 2: tasks 3 and 4". Answer:
{"limits": ["the time of each station is at most the takt time (6 min)"], "checks": ["auxStation1 = 4 + 3", "auxStation2 = 4 + 1", "checkStation1 = auxStation1 <= taktTime", "checkStation2 = auxStation2 <= taktTime"]}

Example 2. Exercise: draw a square centred at the origin whose vertices are 2 from the centre, and its inscribed circle. Lesson: CenterO = (0, 0), V1 = (2, 0), V2 = Rotate(V1, 90°, CenterO), sq1 = Polygon(V1, V2, 4), M1 = Midpoint(V1, V2), incirc1 = Circle(CenterO, M1). Answer:
{"limits": ["every vertex is 2 from the centre", "the inscribed circle is tangent to every side: the distance from its centre to each side equals its radius"], "checks": ["checkVertex1 = abs(Distance(CenterO, Vertex(sq1, 1)) - 2) < 0.001", "checkVertex2 = abs(Distance(CenterO, Vertex(sq1, 2)) - 2) < 0.001", "checkVertex3 = abs(Distance(CenterO, Vertex(sq1, 3)) - 2) < 0.001", "checkVertex4 = abs(Distance(CenterO, Vertex(sq1, 4)) - 2) < 0.001", "checkSide1 = abs(Distance(Center(incirc1), Segment(Vertex(sq1, 1), Vertex(sq1, 2))) - Radius(incirc1)) < 0.001", "checkSide2 = abs(Distance(Center(incirc1), Segment(Vertex(sq1, 2), Vertex(sq1, 3))) - Radius(incirc1)) < 0.001", "checkSide3 = abs(Distance(Center(incirc1), Segment(Vertex(sq1, 3), Vertex(sq1, 4))) - Radius(incirc1)) < 0.001", "checkSide4 = abs(Distance(Center(incirc1), Segment(Vertex(sq1, 4), Vertex(sq1, 1))) - Radius(incirc1)) < 0.001"]}"""


def _describe_lesson(lesson: dict) -> str:
    answers = [q.get("answer", "") for q in lesson.get("questions") or [] if isinstance(q, dict)]
    commands = [s.get("command", "") for s in lesson.get("steps") or [] if isinstance(s, dict)]
    return ("Lesson answers:\n" + "\n".join(f"- {a}" for a in answers if isinstance(a, str)) +
            "\n\nLesson commands:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(commands, 1) if c))


# A number the reviewer worked out itself can be wrong (it once expected 2.24, which is √5, for a distance of
# 3/√5 = 1.34) and then calls a correct lesson wrong. A check may only use numbers from the exercise or the
# lesson's commands, these, and a polygon's vertex numbers (Vertex(poly1, 3)).
_ALWAYS_ALLOWED_NUMBERS = {0.0, 1.0, 2.0, 90.0, 180.0, 360.0, 100.0, 0.001, 0.01}
_TEXT_NUMBER_RE = re.compile(r'\d+(?:[.,]\d+)?')
_CHECK_NUMBER_RE = re.compile(r'(?<![A-Za-z0-9_.])\d+(?:\.\d+)?')  # not the digits of a name such as V2
_VERTEX_INDEX_RE = re.compile(r'\b(Vertex|Element)\(\s*([A-Za-z][A-Za-z0-9]*)\s*,\s*\d+\s*\)')


def allowed_numbers(*texts: str) -> set:
    """Every number written in these texts. "3,4" also counts as 3 and 4: a point, or a decimal comma."""
    numbers = set()
    for text in texts:
        for token in _TEXT_NUMBER_RE.findall(text or ""):
            numbers.add(float(token.replace(",", ".")))
            numbers.update(float(part) for part in re.split(r'[.,]', token) if part)
    return numbers


def _foreign_numbers(command: str, allowed: set) -> list:
    body = _VERTEX_INDEX_RE.sub(r'\1(\2)', command.split("=", 1)[-1])
    return [n for n in _CHECK_NUMBER_RE.findall(body) if float(n) not in allowed and float(n) not in _ALWAYS_ALLOWED_NUMBERS]


def _parse_review(content: str, lesson_names: set, allowed: set | None = None) -> tuple:
    """(limits in words, usable commands, dropped commands with the reason) from the reviewer's JSON.
    allowed: the numbers a check may use (allowed_numbers of the exercise and the lesson's commands)."""
    start, end = content.find("{"), content.rfind("}")
    if start == -1 or end == -1:
        return [], [], []
    review = json.loads(content[start:end + 1])
    if not isinstance(review, dict):
        return [], [], []
    limits = [l for l in review.get("limits", []) if isinstance(l, str)] if isinstance(review.get("limits"), list) else []
    raw = review.get("checks", [])
    commands, dropped = [], []
    for command in raw if isinstance(raw, list) else []:
        if not isinstance(command, str) or len(command) > MAX_COMMAND_CHARS:
            continue
        command = command.strip()
        aux = _AUX_RE.match(command)
        check = _CHECK_RE.match(command)
        if not ((aux and aux.group(1) not in lesson_names) or (check and check.group(1) not in lesson_names)):
            continue  # never overwrite a value of the lesson
        foreign = _foreign_numbers(command, allowed) if allowed is not None else []
        if check and _EQUALITY_RE.search(command):
            dropped.append(f"{command} (restates the lesson's formula)")
        elif foreign:
            dropped.append(f"{command} (numbers not in the exercise or the lesson: {', '.join(foreign)})")
        else:
            commands.append(command)
    # A check that uses a dropped aux value cannot be evaluated: drop it too
    dropped_aux = {m.group(1) for d in dropped for m in [_AUX_RE.match(d)] if m}
    if dropped_aux:
        kept = []
        for command in commands:
            if any(re.search(rf'\b{name}\b', command.split("=", 1)[-1]) for name in dropped_aux):
                dropped.append(f"{command} (uses a dropped aux value)")
            else:
                kept.append(command)
        commands = kept
    return limits, commands[:MAX_CHECK_COMMANDS], dropped


def _parse_checks(content: str, lesson_names: set, allowed: set | None = None) -> list:
    return _parse_review(content, lesson_names, allowed)[1]


_DEFINITION_RE = re.compile(r'^\s*([A-Za-z][A-Za-z0-9]*)\s*[:=]')
MAX_MEASURED_VALUES = 20


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def build_repair_note(lesson: dict, values: dict) -> str | None:
    """The note for one more generation of an exercise whose delivered lesson GeoGebra found wrong: the checks
    that came out false in the browser (values: name -> number, as /api/voice receives them) and what the
    lesson measured. None when no check is false. Only the signed lesson's own text and numbers go into the
    note, never a name or text sent by the browser."""
    steps = [s for s in lesson.get("steps") or [] if isinstance(s, dict) and isinstance(s.get("command"), str)]
    checks = [c for c in lesson.get("checks") or [] if isinstance(c, str)]
    commands = [s["command"].strip() for s in steps if s["command"].strip()] + checks
    names = set(check_names([{"command": c} for c in commands]))
    false = []
    for command in commands:
        m = _DEFINITION_RE.match(command)
        if m and m.group(1) in names and _number(values.get(m.group(1))) and values[m.group(1)] == 0:
            false.append(command)
    if not false:
        return None
    measured = []
    for name in sorted(defined_names(steps) - names):
        value = values.get(name)
        if _number(value):
            measured.append(f"{name} = {format_value(float(value))}")
        elif isinstance(value, list) and len(value) == 2 and all(_number(v) for v in value):
            measured.append(f"{name} = ({format_value(float(value[0]))}, {format_value(float(value[1]))})")
    lesson_commands = [s["command"].strip() for s in steps if s["command"].strip()]
    return (
        "[SYSTEM VALIDATION - CRITICAL] A previous lesson for this exercise was run in GeoGebra, and its result "
        "breaks conditions that every correct solution must meet. These checks came out FALSE on the board:\n" +
        "\n".join(f"- {c}" for c in dict.fromkeys(false)) +
        ("\nValues GeoGebra measured in that lesson: " + ", ".join(measured[:MAX_MEASURED_VALUES]) if measured else "") +
        "\nIts commands were:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(lesson_commands, 1)) +
        "\nThe method of that lesson is wrong: its result comes from a construction or a formula that does not "
        "have the property the exercise asks for. Write the complete lesson again from scratch, with a correct "
        "method whose result meets every one of these conditions. The student never saw that lesson: do NOT "
        "mention it, this correction or any earlier attempt in the speeches or answers."
    )


def write_checks(client, models: list, exercise_content: list, lesson: dict) -> list | None:
    """GeoGebra commands (aux values and checks) that test the lesson's solution ([] when there is no limit
    to test). None if the review failed (provider error, cut or empty answer): the lesson then goes on
    without these checks and the UI says it could not be verified."""
    messages = [
        {"role": "system", "content": CHECKER_PROMPT},
        {"role": "user", "content": exercise_content + [{"type": "text", "text": _describe_lesson(lesson)}]},
    ]
    try:
        response = client.chat.send(models=models, messages=messages, temperature=0, response_format={'type': 'json_object'},
                                    **completion_limits(models, CHECKER_MAX_TOKENS, CHECKER_REASONING_BUDGET))
        log_usage("Checker", response)
        problem = response_problem(response)
        if problem:
            logger.warning(f"The checker's answer is {problem}: the lesson goes on without its checks")
            return None
        exercise_text = " ".join(p.get("text", "") for p in exercise_content if isinstance(p, dict) and p.get("type") == "text")
        lesson_commands = [s.get("command", "") for s in lesson.get("steps") or [] if isinstance(s, dict)]
        allowed = allowed_numbers(exercise_text, *[c for c in lesson_commands if isinstance(c, str)])
        limits, commands, dropped = _parse_review(response.choices[0].message.content or "",
                                                  defined_names(lesson.get("steps")), allowed)
    except Exception as exc:
        logger.warning(f"The checker call failed, the lesson goes on without its checks: {exc}")
        return None
    logger.info(f"Checker limits: {limits}")
    logger.info(f"Checker wrote: {commands}")
    if dropped:
        logger.info(f"Checker commands dropped: {dropped}")
    return commands
