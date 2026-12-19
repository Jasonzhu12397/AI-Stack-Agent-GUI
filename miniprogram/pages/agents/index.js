const { request, requireLogin } = require('../../utils/api');

Page({
  data: { agents: [], error: '', loading: false },
  onShow() {
    if (!requireLogin()) return;
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await request('/agents');
      this.setData({ agents: res.data || [] });
    } catch (err) {
      this.setData({ error: err.message || '加载失败' });
    } finally {
      this.setData({ loading: false });
    }
  },
  openDetail(e) {
    wx.navigateTo({ url: `/pages/agent-detail/index?id=${encodeURIComponent(e.currentTarget.dataset.id)}` });
  }
});
