export default {
  id: 'my-opencode.zen-models',
  async setup({ model }) {
    await model.transform(models => {
      for (const { id } of models.list('opencode')) {
        if (id !== 'muse-ember-1.1-free') {
          models.update('opencode', id, entry => { entry.enabled = false; });
        }
      }
    });
  },
};
