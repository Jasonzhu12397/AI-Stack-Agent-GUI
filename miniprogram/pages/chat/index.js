const { request, requireLogin } = require('../../utils/api');

Page({
  data: {
    agents: [], agentIndex: 0, input: '', busy: false, error: '',
    messages: [], lastRun: null
  },
  onShow() {
    if (!requireLogin()) return;
    this.loadAgents();
  },
  async loadAgents() {
    try {
      const res = await request('/agents');
      const agents = res.data || [];
      this.setData({ agents, error: agents.length ? '' : '当前租户暂无智能体' });
    } catch (err) {
      this.setData({ error: err.message || '加载失败' });
    }
  },
  onAgentChange(e) { this.setData({ agentIndex: Number(e.detail.value) }); },
  onInput(e) { this.setData({ input: e.detail.value, error: '' }); },
  async send() {
    const agent = this.data.agents[this.data.agentIndex];
    if (!agent) return this.setData({ error: '请先选择智能体' });
    if (!this.data.input.trim()) return this.setData({ error: '请输入内容' });
    const userText = this.data.input.trim();
    const messages = this.data.messages.concat([{ role: 'user', text: userText }]);
    this.setData({ busy: true, error: '', input: '', messages });
    try {
      const res = await request(`/agents/${encodeURIComponent(agent.id)}/run`, {
        method: 'POST',
        body: { input_query: userText, execution_mode: 'auto' }
      });
      const run = res.data;
      const summary = run.final_output && run.final_output.summary
        ? run.final_output.summary
        : (run.error_message || '执行完成');
      this.setData({
        lastRun: run,
        messages: messages.concat([{ role: 'assistant', text: summary, status: run.state }])
      });
    } catch (err) {
      this.setData({
        messages: messages.concat([{ role: 'assistant', text: err.message || '执行失败', status: 'FAILED' }]),
        error: err.message || '执行失败'
      });
    } finally {
      this.setData({ busy: false });
    }
  }
});
