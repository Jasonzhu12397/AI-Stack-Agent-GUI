const { request } = require('../../utils/api');

Page({
  data: { baseUrl: '', principal: null, health: null, error: '' },
  onShow() {
    const app = getApp();
    this.setData({
      baseUrl: app.globalData.baseUrl,
      principal: app.globalData.principal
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
  logout() {
    getApp().clearSession();
    this.setData({ principal: null });
    wx.reLaunch({ url: '/pages/login/index' });
  }
});
