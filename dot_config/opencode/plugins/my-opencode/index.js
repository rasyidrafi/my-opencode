export default {
  id: 'local.my-opencode',
  async setup(ctx) {
    await ctx.tool.transform(editor => {
      editor.remove('opencode_worktree_remove');
    });
  },
};
