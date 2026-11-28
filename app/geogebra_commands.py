import re

# Real GeoGebra commands the model is allowed to emit. It covers every command documented in
# app/prompts/ plus other common ones, so a correct lesson is never rejected. Anything
# capitalized and followed by "(" that is not listed here is treated as a hallucination
# (e.g. RegularPolygon, Incenter, Circumcenter, Orthocenter, Label, VerticalAsymptote).
VALID_COMMANDS = frozenset({
    # Points, lines and polygons
    "Point", "PointIn", "ClosestPoint", "Midpoint", "Intersect", "IntersectPath",
    "Segment", "Line", "Ray", "Vector", "Polygon", "Polyline", "RigidPolygon",
    "PerpendicularLine", "ParallelLine", "PerpendicularBisector", "AngleBisector",
    "Tangent", "Direction", "UnitVector", "PerpendicularVector", "UnitPerpendicularVector",
    "Corner", "Vertex", "Centroid", "Barycenter",
    # Circles, arcs and conics
    "Circle", "Semicircle", "Arc", "Sector", "CircularArc", "CircularSector",
    "CircumcircularArc", "CircumcircularSector", "Incircle", "Center", "Radius", "Diameter",
    "Conic", "Ellipse", "Hyperbola", "Parabola", "Focus", "Directrix", "Axes",
    "MajorAxis", "MinorAxis", "SemiMajorAxisLength", "SemiMinorAxisLength",
    "Eccentricity", "LinearEccentricity", "Parameter", "Polar", "OsculatingCircle",
    # Triangles
    "TriangleCenter", "TriangleCurve", "Trilinear",
    # Measurement
    "Angle", "Distance", "Area", "Perimeter", "Circumference", "Length", "Slope",
    "Curvature", "AffineRatio", "CrossRatio",
    # Transformations and matrices
    "Translate", "Rotate", "Reflect", "Dilate", "Shear", "Stretch", "ApplyMatrix",
    "Determinant", "Invert", "Transpose", "Identity", "Dot", "Cross",
    # Functions and calculus
    "Function", "If", "Curve", "Root", "Roots", "ComplexRoot", "Extremum", "InflectionPoint",
    "Asymptote", "Derivative", "Integral", "IntegralBetween", "NIntegral", "Limit",
    "LimitAbove", "LimitBelow", "TaylorPolynomial", "UpperSum", "LowerSum", "LeftSum",
    "RectangleSum", "TrapezoidalSum", "SlopeField", "SolveODE", "NSolveODE", "Polynomial",
    "Spline", "Numerator", "Denominator", "Degree", "Coefficients", "Factor", "Expand",
    "Simplify", "Division", "Iteration", "IterationList",
    # Lists, sequences and loci
    "Sequence", "Element", "First", "Last", "Take", "Append", "Join", "Flatten", "Reverse",
    "Sort", "Unique", "Zip", "KeepIf", "RemoveUndefined", "IndexOf", "Count", "CountIf",
    "Sum", "Product", "Min", "Max", "Locus", "LocusEquation",
    # Discrete math (needs "discrete" in the applet's preloadModules, see static/app.js)
    "ConvexHull", "Voronoi", "DelaunayTriangulation", "MinimumSpanningTree",
    "ShortestDistance", "TravelingSalesman",
    # Numbers
    "Mod", "Div", "GCD", "LCM", "RandomBetween", "RandomElement", "RandomUniform",
    "RandomNormal", "ToPoint", "ToComplex", "ToPolar",
    # Statistics and charts
    "Mean", "Median", "Mode", "SD", "SampleSD", "Variance", "SampleVariance", "Q1", "Q3",
    "Covariance", "CorrelationCoefficient", "Classes", "Frequency", "FitLine", "FitLineX",
    "FitPoly", "FitExp", "FitLog", "FitPow", "FitSin", "FitLogistic", "BarChart",
    "Histogram", "BoxPlot", "DotPlot", "FrequencyPolygon", "LineGraph", "PieChart",
    "Normal", "BinomialDist",
    # Text
    "Text", "FormulaText", "FractionText", "SurdText", "ScientificText", "TableText", "Name",
    # Interactivity, view and style
    "Slider", "Checkbox", "StartAnimation", "SetValue", "SetCoords", "ZoomIn", "ZoomOut",
    "CenterView", "Pan", "ShowAxes", "ShowGrid", "ShowLabel", "ShowLayer", "HideLayer",
    "SetColor", "SetDynamicColor", "SetBackgroundColor", "SetLineThickness", "SetLineStyle",
    "SetPointSize", "SetPointStyle", "SetFilling", "SetCaption", "SetLabelMode",
    "SetVisibleInView", "SetConditionToShowObject", "SetFixed", "SetLayer", "SetTrace",
    "Rename", "Delete", "UpdateConstruction",
})

_STRING_RE = re.compile(r'"[^"]*"')
_CALL_RE = re.compile(r'\b([A-Z][A-Za-z0-9]*)\s*\(')
# "funcF(x) = ..." defines a function, so later calls to it are not commands
_FUNCTION_DEF_RE = re.compile(r'^\s*([A-Za-z][A-Za-z0-9]*)\s*\(\s*[a-z][A-Za-z0-9]*\s*\)\s*:?=')


def _step_commands(steps):
    if not isinstance(steps, list):
        return
    for step in steps:
        if isinstance(step, dict) and isinstance(step.get("command"), str):
            yield step, step["command"]


def _called_names(cmd: str) -> list:
    return _CALL_RE.findall(_STRING_RE.sub('""', cmd))


def find_unknown_commands(steps) -> list:
    """Return the capitalized command names used in the lesson that GeoGebra does not have."""
    defined = set()
    for _, cmd in _step_commands(steps):
        m = _FUNCTION_DEF_RE.match(cmd)
        if m:
            defined.add(m.group(1))

    unknown = []
    for _, cmd in _step_commands(steps):
        for name in _called_names(cmd):
            if name not in VALID_COMMANDS and name not in defined and name not in unknown:
                unknown.append(name)
    return unknown


def build_retry_note(unknown: list) -> str:
    return (
        "[SYSTEM VALIDATION - CRITICAL] A previous answer to this request was REJECTED because it used "
        f"GeoGebra commands that DO NOT EXIST: {', '.join(unknown)}. "
        "Write the complete lesson again from scratch. You MUST use ONLY commands from this list of valid "
        f"GeoGebra commands: {', '.join(sorted(VALID_COMMANDS))}."
    )


# --- Does the lesson draw anything? ------------------------------------------------------------------
# TutorGebra is a visual tutor, but the model sometimes answers with numbers only, typically when it rewrites
# a lesson after a validation note (it then focuses on the numbers and drops the diagram).

# Commands that put something visible on the board
DRAWING_COMMANDS = frozenset({
    "Polygon", "Polyline", "Segment", "Line", "Ray", "Vector", "Circle", "Ellipse", "Hyperbola", "Parabola",
    "Conic", "Semicircle", "CircularArc", "CircularSector", "Function", "Curve", "Text", "Point", "PointIn",
    "Intersect", "Midpoint", "Centroid", "Center", "TriangleCenter", "Incircle", "Tangent", "PerpendicularLine",
    "ParallelLine", "PerpendicularBisector", "AngleBisector", "Angle", "Locus", "ConvexHull", "FitLine",
    "Asymptote", "Extremum", "Root", "Focus", "Vertex", "Directrix", "MajorAxis", "MinorAxis", "InflectionPoint",
    "Integral", "IntegralBetween", "UpperSum", "LowerSum", "Translate", "Rotate", "Reflect", "Dilate",
    "ApplyMatrix", "BarChart", "Histogram", "BoxPlot", "DotPlot", "StemPlot", "PieChart", "Slider", "Sequence",
})
_POINT_RE = re.compile(r'^\s*[A-Z][A-Za-z0-9]*\s*=\s*\(')                        # A = (1, 2)
_NAMED_EQUATION_RE = re.compile(r'^\s*[A-Za-z][A-Za-z0-9]*\s*:')                  # line1: y = 2x + 1
_BARE_EQUATION_RE = re.compile(r'^[^=<>!]*\b[xy]\b[^=<>!]*(?<![<>!=])=(?!=)')       # y = 2x + 1, x^2 + y^2 = 16


_CHECK_OR_AUX_RE = re.compile(r'^\s*(?:check|aux)[A-Za-z0-9]*\s*[:=]')  # booleans and helper numbers, never visible


def _draws(cmd: str) -> bool:
    if not cmd.strip() or _CHECK_OR_AUX_RE.match(cmd):
        return False
    if _POINT_RE.match(cmd) or _FUNCTION_DEF_RE.match(cmd) or _NAMED_EQUATION_RE.match(cmd):
        return True
    if _BARE_EQUATION_RE.match(cmd):
        return True
    return any(name in DRAWING_COMMANDS for name in _called_names(cmd))


def lesson_draws_something(steps) -> bool:
    return any(_draws(cmd) for _, cmd in _step_commands(steps))


def build_drawing_retry_note() -> str:
    return (
        "[SYSTEM VALIDATION - CRITICAL] A previous answer to this request was REJECTED because its lesson draws "
        "NOTHING on the board: every command only computes numbers or checks. TutorGebra is a visual tutor. Follow "
        "VISUALIZATION CHOICE and draw the situation (for example a block diagram with one Polygon box per station "
        "joined by Vector arrows and labelled with Text, the graph of the function with its key points, a bar chart, "
        "or the figure itself), keeping every calculation and check. Write the complete lesson again from scratch."
    )


_RESTRICTED_SOURCE_RE = re.compile(r'\bFunction\s*\(\s*([A-Za-z][A-Za-z0-9]*)\s*,')


def _is_hidden_later(steps, name: str) -> bool:
    hide_re = re.compile(
        rf'\b(?:SetVisibleInView\s*\(\s*{re.escape(name)}\s*,\s*1\s*,\s*false|'
        rf'SetConditionToShowObject\s*\(\s*{re.escape(name)}\s*,\s*false)\s*\)'
    )
    return any(hide_re.search(cmd) for _, cmd in _step_commands(steps))


def hide_restricted_function_sources(steps) -> list:
    """Hide a lesson function that is drawn again restricted with Function(funcF, a, b).

    GeoGebra keeps drawing funcF complete, so the board shows the curve twice, including the negative
    branch an applied quantity cannot have. Unless the lesson already hides funcF, a step
    SetVisibleInView(funcF, 1, false) (no speech) is inserted right after the restriction.
    Returns the names hidden, for logging.
    """
    if not isinstance(steps, list):
        return []
    defined, hidden = set(), []
    i = 0
    while i < len(steps):
        cmd = steps[i].get("command") if isinstance(steps[i], dict) else None
        if isinstance(cmd, str):
            for name in _RESTRICTED_SOURCE_RE.findall(_STRING_RE.sub('""', cmd)):
                if name in defined and name not in hidden and not _is_hidden_later(steps, name):
                    steps.insert(i + 1, {"command": f"SetVisibleInView({name}, 1, false)", "speech": ""})
                    hidden.append(name)
            m = _FUNCTION_DEF_RE.match(cmd)
            if m:
                defined.add(m.group(1))
        i += 1
    return hidden


# --- Known wrong methods ------------------------------------------------------------------------------
# Mistakes models have made despite the prompt's rules, found in the commands themselves. Each one is a
# (kind, description) pair; the description goes to the retry note, so it says what to do instead.
# GPT-4o drew a pentagon's "incircle" as Incircle(V1, V2, Vertex(pentagon, 3)), the incircle of a triangle of
# three of its vertices (area 4.8 instead of 32.90), and wrote C = (3, height) four steps before height = ...

_DEFINED_NAME_RE = re.compile(r'^\s*([A-Za-z][A-Za-z0-9]*)\s*(?:\(\s*[A-Za-z][A-Za-z0-9]*\s*\))?\s*[:=](?!=)')
_NAME_RE = re.compile(r'\b[A-Za-z][A-Za-z0-9]*\b')
_INTEGER_RE = re.compile(r'^\d+$')


def _call_arguments(cmd: str, command: str) -> list:
    """The top-level arguments of every call to `command` in cmd, e.g. [['V1', 'V2', '5']] for Polygon."""
    body = _STRING_RE.sub('""', cmd)
    calls = []
    for match in re.finditer(rf'\b{command}\s*\(', body):
        depth, current, args = 0, "", []
        for ch in body[match.end():]:
            if ch == ")" and depth == 0:
                args.append(current.strip())
                calls.append(args)
                break
            if ch == "," and depth == 0:
                args.append(current.strip())
                current = ""
                continue
            depth = max(0, depth + (ch in "([{") - (ch in ")]}"))
            current += ch
    return calls


def _incircle_of_polygon_vertices(commands: list) -> list:
    """Incircle(...) on vertices of a polygon of 4 or more sides: that draws the incircle of a triangle."""
    polygons = []  # (name or None, its defining points, number of sides)
    for cmd in commands:
        defined = _DEFINED_NAME_RE.match(cmd)
        for args in _call_arguments(cmd, "Polygon"):
            if len(args) == 3 and _INTEGER_RE.match(args[2]) and int(args[2]) >= 4:
                polygons.append((defined.group(1) if defined else None, set(args[:2]), int(args[2])))
            elif len(args) >= 4:
                polygons.append((defined.group(1) if defined else None, set(args), len(args)))
    problems = []
    for i, cmd in enumerate(commands):
        for args in _call_arguments(cmd, "Incircle"):
            for name, points, sides in polygons:
                vertices = [a for a in args if a in points or
                            (name and re.match(rf'^Vertex\(\s*{name}\s*,', a))]
                if len(vertices) >= 2:
                    problems.append(("incircle", (
                        f"step {i + 1}, `{cmd}`, draws the incircle of a TRIANGLE made of vertices of the "
                        f"{sides}-sided polygon{f' `{name}`' if name else ''}, not the polygon's inscribed circle. "
                        "Incircle is only for triangles: the inscribed circle of a regular polygon is centred at "
                        "the polygon's centre and passes through the midpoint of a side, "
                        "`M1 = Midpoint(V1, V2)` then `incirc1 = Circle(CenterO, M1)` (its radius is the apothem).")))
                    break
    return problems


def _used_before_defined(commands: list) -> list:
    """Names a step uses that the lesson only defines in a later step."""
    first = {}
    for i, cmd in enumerate(commands):
        defined = _DEFINED_NAME_RE.match(cmd)
        if defined and defined.group(1) not in first:
            first[defined.group(1)] = i
    problems = []
    for i, cmd in enumerate(commands):
        defined = _DEFINED_NAME_RE.match(cmd)
        own = defined.group(1) if defined else None
        for name in dict.fromkeys(_NAME_RE.findall(_STRING_RE.sub('""', cmd))):
            if name != own and first.get(name, -1) > i:
                problems.append(("order", (
                    f"step {i + 1}, `{cmd}`, uses `{name}`, which is only defined in step {first[name] + 1}. "
                    "GeoGebra runs the steps in order, so that object is built from a value that does not exist "
                    f"yet. Define `{name}` in an earlier step than any step that uses it.")))
    return problems


_TRIANGLE_RE = re.compile(r'tri[aá]ng', re.IGNORECASE)


def find_method_errors(steps, exercise_text: str | None = None) -> list:
    """Known wrong methods in the lesson's commands, as (kind, description) pairs.

    A false alarm would warn the student about a correct lesson, so each rule only fires when it cannot be
    right. The Incircle rule needs the exercise's text (with the photo's text, if any): an exercise about a
    triangle may legitimately ask for the incircle of three vertices of a square, and with no text (a photo
    nothing was read from) the rule is skipped."""
    commands = [step.get("command") if isinstance(step, dict) and isinstance(step.get("command"), str) else ""
                for step in (steps if isinstance(steps, list) else [])]
    errors = _used_before_defined(commands)
    if isinstance(exercise_text, str) and exercise_text.strip() and not _TRIANGLE_RE.search(exercise_text):
        errors = _incircle_of_polygon_vertices(commands) + errors
    return errors


def build_method_retry_note(errors: list) -> str:
    return (
        "[SYSTEM VALIDATION - CRITICAL] A previous answer to this request was REJECTED because its method is "
        "wrong:\n" + "\n".join(f"- {description}" for _, description in errors) +
        "\nWrite the complete lesson again from scratch with a correct method. The student never saw that answer: "
        "do NOT mention it or this correction in the speeches or answers."
    )


def blank_unknown_commands(steps, unknown: list) -> None:
    """Last resort: keep the explanation but drop commands GeoGebra would reject with a popup."""
    for step, cmd in _step_commands(steps):
        if any(name in unknown for name in _called_names(cmd)):
            step["command"] = ""
