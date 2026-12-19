const { request, requireLogin } = require('../../utils/api');

Page({
  data: {
    id: '', agent: null, input: '', output: '', busy: false,
    memory: [], memoryKind: 'SEMANTIC', memoryContent: '', error: ''
  },
  onLoad(options) { this.setData({ id: options.id }); },
  onShow() {
    if (!requireLogin()) return;
    if (this.data.id) { this.loadAgent(); this.loadMemory(); }
  },
  async loadAgent() {
    try {
      const res = await request('/agents');
      const agent = (res.data || []).find(a => a.id === this.data.id);
      this.setData({ agent, error: agent ? '' : '未找到该智能体' });
    } catch (err) { this.setData({ error: err.message }); }
  },
  async loadMemory() {
    try {
      const res = await request(`/agents/${encodeURIComponent(this.data.id)}/memory`);
      this.setData({ memory: res.entries || [] });
    } catch (err) { this.setData({ error: err.message }); }
  },
  onInput(e) { this.setData({ input: e.detail.value }); },
  onMemoryKind(e) { this.setData({ memoryKind: e.detail.value }); },
  onMemoryContent(e) { this.setData({ memoryContent: e.detail.value }); },
  async run() {
    if (!this.data.input.trim()) return this.setData({ error: '请输入任务' });
    this.setData({ busy: true, error: '', output: '' });
    try {
      const res = await request(`/agents/${encodeURIComponent(this.data.id)}/run`, {
        method: 'POST',
        body: { input_query: this.data.input.trim(), execution_mode: 'auto' }
      });
      const run = res.data;
      this.setData({
        output: (run.final_output && run.final_output.summary) || run.error_message || run.state
      });
    } catch (err) {
      this.setData({ error: err.message || '执行失败' });
    } finally { this.setData({ busy: false }); }
  },
  async addMemory() {
    if (!this.data.memoryContent.trim()) return;
    try {
      await request(`/agents/${encodeURIComponent(this.data.id)}/memory`, {
        method: 'POST',
        body: { kind: this.data.memoryKind, content: this.data.memoryContent.trim(), tags: ['miniprogram'] }
      });
      this.setData({ memoryContent: '' });
      this.loadMemory();
    } catch (err) { this.setData({ error: err.message }); }
  },
  async consolidate() {
    try {
      await request(`/agents/${encodeURIComponent(this.data.id)}/memory/consolidate`, { method: 'POST', body: {} });
      this.loadMemory();
    } catch (err) { this.setData({ error: err.message }); }
  }
});
