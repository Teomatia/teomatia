# LLM Classifier for TutorGebra

This document details the Artificial Intelligence models used in **TutorGebra** and their role in the application.

> **GPT models are no longer used.** Since November 2026 every call TutorGebra makes (the classifier, the lesson and its reviewer) goes to **Claude Sonnet 5.5** (`anthropic/claude-sonnet-5.5`). `openai/gpt-4o` and `openai/gpt-4o-mini` were dropped because they hallucinated too often: see [Retired models](#retired-models-gpt-4o-and-gpt-4o-mini).

---

## Claude Sonnet 5.5 (`anthropic/claude-sonnet-5.5`)

The only model of the application, in three roles:

1. **Classifier (Auto mode):** reads the photo, if any (OCR), and classifies the exercise as `formula` or `reasoning`.
2. **Lesson writer:** writes the GeoGebra commands and the teacher's speech. It reasons before answering, so `app/provider.py` gives it a reasoning budget on top of `max_tokens`.
3. **Reviewer (`app/checker.py`):** writes the GeoGebra checks that test the lesson's solution against the limits of the exercise.

**Fallback:** there is no second model. OpenRouter serves Claude Sonnet 5.5 from several providers (Anthropic, Google, Amazon Bedrock, Azure...) and moves to another one when a provider fails.

---

## 💡 The "Auto" System (Smart Routing)

When the user selects **"Auto"** (the default), TutorGebra executes the following workflow:

1. **Classification:** a short Claude Sonnet 5.5 call receives the user's text and image, extracts any mathematical text from the image, and classifies the exercise:
   * `formula`: known formulas with the given data (EOQ, OEE, areas, derivatives, drawing a given figure...).
   * `reasoning`: deciding, grouping, ordering or optimizing (line balancing, linear programming, scheduling, period-by-period calculations...). A failed classification also counts as `reasoning`.
2. **Topic modules:** the extracted text joins the user's text to pick the modules of the system prompt (`app/prompt_modules.py`).
3. **Lesson:** both kinds are solved by Claude Sonnet 5.5. A `reasoning` exercise first shows the student a "may take up to a minute" message, and its image is replaced by the extracted text.

Choosing **"Claude Sonnet 5.5"** manually skips the classification: the exercise (and its image) goes as it is, and a photo gets every module of the system prompt.

---

## Retired models: GPT-4o and GPT-4o-mini

Until November 2026 Auto mode classified exercises with `openai/gpt-4o-mini` and solved formula exercises with `openai/gpt-4o`. Both were removed because of their hallucinations, which the rules of the system prompt did not stop:

* **They ignored `(FATAL ERROR)` rules.** Asked for the incircle of a regular pentagon, GPT-4o wrote `Incircle(V1, V2, Vertex(pentagon, 3))`: the incircle of the triangle formed by three of the vertices, an off-centre circle with an area of 4.8 instead of 32.90. The system prompt forbids exactly that.
* **They used variables before defining them** (GPT-4o in a ladder exercise with a right triangle), so commands failed on the board.
* **They chose wrong methods in reasoning exercises** (line balancing, optimization, scheduling): those exercises had already been moved to Claude before GPT was dropped.
* **gpt-4o-mini** hallucinated with complex problems and had already stopped writing lessons; it remained only as the classifier.

Claude Sonnet 5.5 solved the same exercises correctly. It costs more per lesson (in the pentagon test, $0.046 against $0.021 with GPT-4o), a price accepted in exchange for correct lessons.
