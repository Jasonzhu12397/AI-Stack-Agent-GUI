const { request } = require('../../utils/api');

Page({
  data: { identifier: '', password: '', busy: false, error: '' },
  onInput(e) { this.setData({ [e.currentTarget.dataset.field]: e.detail.value, error: '' }); },
  async submit() {
    if (!this.data.identifier || !this.data.password) {
      this.setData({ error: '请输入账号和密码' });
      return;
    }
    this.setData({ busy: true, error: '' });
    try {
      const res = await request('/auth/login', {
        method: 'POST',
        body: { identifier: this.data.identifier.trim(), password: this.data.password }
      });
      getApp().setSession(res.data);
      wx.showToast({ title: '登录成功', icon: 'success' });
      const pages = getCurrentPages();
      if (pages.length > 1) wx.navigateBack();
      else wx.switchTab({ url: '/pages/chat/index' });
    } catch (err) {
      this.setData({ error: err.message || '登录失败' });
    } finally {
      this.setData({ busy: false });
    }
  },
  wechatLogin() {
    wx.login({
      success: async (loginResult) => {
        if (!loginResult.code) {
          this.setData({ error: '微信登录未返回 code' });
          return;
        }
        this.setData({ busy: true, error: '' });
        try {
          const res = await request('/auth/wechat/login', {
            method: 'POST',
            body: { code: loginResult.code }
          });
          getApp().setSession(res.data);
          wx.showToast({ title: '登录成功', icon: 'success' });
          const pages = getCurrentPages();
          if (pages.length > 1) wx.navigateBack();
          else wx.switchTab({ url: '/pages/chat/index' });
        } catch (err) {
          this.setData({ error: err.message || '微信登录失败' });
        } finally {
          this.setData({ busy: false });
        }
      },
      fail: (err) => this.setData({ error: err.errMsg || '微信登录失败' })
    });
  },
  openSettings() { wx.navigateTo({ url: '/pages/settings/index' }); }
});
