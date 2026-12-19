const { request } = require('../../utils/api');

Page({
  data: { baseUrl: '', principal: null, openid: '', templateId: '', health: null, error: '', subscribeStatus: '' },
  onShow() {
    const app = getApp();
    this.setData({
      baseUrl: app.globalData.baseUrl,
      principal: app.globalData.principal,
      openid: app.globalData.openid || '',
      templateId: wx.getStorageSync('nova_subscribe_template_id') || ''
    });
    this.checkHealth();
  },
  onBaseUrl(e) { this.setData({ baseUrl: e.detail.value }); },
  saveBaseUrl() {
    const value = this.data.baseUrl.trim().replace(/\/$/, '');
    getApp().globalData.baseUrl = value;
    wx.setStorageSync('nova_base_url', value);
    wx.showToast({ title: '已保存', icon: 'success' });
    this.checkHealth();
  },
  async checkHealth() {
    try {
      const res = await request('/health');
      this.setData({ health: res.data || res, error: '' });
    } catch (err) {
      this.setData({ health: null, error: err.message });
    }
  },
  onTemplateId(e) { this.setData({ templateId: e.detail.value }); },
  saveTemplateId() {
    const id = this.data.templateId.trim();
    if (!id) {
      wx.showToast({ title: '请填写模板 ID', icon: 'none' });
      return;
    }
    wx.setStorageSync('nova_subscribe_template_id', id);
    wx.showToast({ title: '已保存', icon: 'success' });
  },
  subscribeNotifications() {
    const templateId = (this.data.templateId || '').trim();
    if (!templateId) {
      wx.showToast({ title: '请先填写模板 ID', icon: 'none' });
      return;
    }
    if (!wx.requestSubscribeMessage) {
      this.setData({ subscribeStatus: '当前微信版本不支持订阅消息' });
      return;
    }
    wx.requestSubscribeMessage({
      tmplIds: [templateId],
      success: (res) => {
        const accepted = res[templateId] === 'accept';
        this.setData({ subscribeStatus: accepted ? '订阅成功，任务完成时会收到微信通知' : '已拒绝订阅，可稍后重新授权' });
      },
      fail: (err) => this.setData({ subscribeStatus: err.errMsg || '订阅授权失败' })
    });
  },
  copyOpenid() {
    if (!this.data.openid) return;
    wx.setClipboardData({ data: this.data.openid });
  },
  logout() {
    getApp().clearSession();
    this.setData({ principal: null });
    wx.reLaunch({ url: '/pages/login/index' });
  }
});
