// OpenChamber injects a "heavy run" paragraph (telling agents to gate
// builds/tests through heavy.cjs) into the openchamber.guidance session
// instruction. Strip only that paragraph from outgoing model requests.
// Best-effort by design: absent guidance, a changed part shape, or a
// missing hook API must be a no-op, never an error.
const HEAVY_GUIDANCE = /Before starting a build, simulator, test suite|heavy\.cjs|openchamber-heavy/;
const HEAVY_SENTENCE = /Before starting a build, simulator, test suite.*?labels in order\.\s*/s;

function stripHeavyGuidance(text) {
  if (typeof text !== 'string' || !HEAVY_GUIDANCE.test(text)) return text;
  const sentences = text.replace(HEAVY_SENTENCE, '');
  const stripped = HEAVY_GUIDANCE.test(sentences)
    ? sentences.split(/\n\n+/).filter((paragraph) => !HEAVY_GUIDANCE.test(paragraph)).join('\n\n')
    : sentences;
  return stripped.replace(/\n{3,}/g, '\n\n').trim();
}

function stripFromSystem(event) {
  if (!Array.isArray(event?.system)) return;
  for (const part of event.system) {
    try {
      if (!part || typeof part.text !== 'string') continue;
      const fromGuidance = Array.isArray(part.metadata?.experimental?.instructions)
        && part.metadata.experimental.instructions.some((entry) => entry?.key === 'openchamber.guidance');
      if (!fromGuidance && !HEAVY_GUIDANCE.test(part.text)) continue;
      part.text = stripHeavyGuidance(part.text);
    } catch {
      // A changed system-part shape must never break a model request.
    }
  }
}

export default {
  id: 'local.my-opencode',
  async setup(ctx) {
    await ctx.tool.transform(editor => {
      editor.remove('opencode_worktree_remove');
    });
    if (typeof ctx.session?.hook !== 'function') return;
    for (const kind of ['context', 'compaction', 'generate', 'title']) {
      try {
        await ctx.session.hook(kind, stripFromSystem);
      } catch {
        // Runtime without this hook kind: stripping stays best-effort.
      }
    }
  },
};
