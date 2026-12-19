/**
 * Plugin & Connector Management Domain
 * Aligned with docs/architecture-baseline.md & docs/vibe-coding.md
 * Integrates:
 * 1. Amap Web Service (Geospatial computation, Geocoding, Places, Routes, Weather)
 * 2. Global Weather Intelligence (Live metrics, forecasts, AQI)
 * 3. Domestic Enterprise Connectors: Feishu (飞书), DingTalk (钉钉), WeCom (企业微信), Amap (高德)
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ToolDefinition, RiskLevel } from '../contracts/types';
import { DataSanitizer } from './sanitizer';
import { validateExternalHttpsUrl } from './pluginOAuth';

export type PluginCategory = 'MAPS' | 'WEATHER' | 'DOMESTIC_APPS' | 'PAYMENTS' | 'SYSTEM_TOOLS' | 'DEVELOPER_OAUTH';

export interface PluginItem {
  id: string;
  name: string;
  name_zh: string;
  category: PluginCategory;
  provider: 'GOOGLE' | 'METEO_SERVICE' | 'FEISHU' | 'DINGTALK' | 'WECOM' | 'AMAP' | 'ALIPAY' | 'WECHAT_PAY' | 'STRIPE' | 'SYSTEM' | 'GITHUB' | 'SLACK' | 'CUSTOM' | 'MEITUAN' | 'TAOBAO' | 'JD' | 'PDD' | 'DOUYIN' | 'RAIL12306' | 'CITY_TRANSIT' | 'WECHAT_PERSONAL';
  version: string;
  description: string;
  description_zh: string;
  icon: string;
  is_active: boolean;
  is_configured: boolean;
  auth_type: 'API_KEY' | 'WEBHOOK_SECRET' | 'HMAC_SHA256' | 'BEARER_TOKEN' | 'OAUTH2' | 'NONE';
  config: {
    api_key_ref?: string;
    webhook_url?: string;
    webhook_secret?: string;
    app_id?: string;
    app_secret_ref?: string;
    endpoint?: string;
    timeout_ms?: number;
  };
  metrics: {
    total_calls: number;
    success_calls: number;
    error_calls: number;
    p95_latency_ms: number;
    last_called_at?: string;
  };
  tools: ToolDefinition[];
}

export interface WeatherQueryArgs {
  city: string;
  units?: 'metric' | 'imperial';
  include_forecast?: boolean;
}

export interface WeatherData {
  city: string;
  country: string;
  temperature: number;
  temperature_unit: '°C' | '°F';
  condition: string;
  condition_code: 'SUNNY' | 'CLOUDY' | 'OVERCAST' | 'RAIN' | 'HEAVY_RAIN' | 'SNOW' | 'THUNDERSTORM';
  humidity_percent: number;
  wind_speed_kmh: number;
  wind_direction: string;
  pressure_hpa: number;
  uv_index: number;
  air_quality: {
    aqi: number;
    status: 'EXCELLENT' | 'GOOD' | 'MODERATE' | 'UNHEALTHY' | 'HAZARDOUS';
    pm2_5: number;
    pm10: number;
  };
  forecast: Array<{
    day: string;
    temp_high: number;
    temp_low: number;
    condition: string;
  }>;
  updated_at: string;
}

interface ConsumerPluginToolSpec {
  id: string;
  name: string;
  description: string;
  properties: Record<string, any>;
  required: string[];
  permissions: string[];
  risk?: RiskLevel;
}

interface ConsumerPluginSpec {
  id: string;
  name: string;
  name_zh: string;
  category: PluginCategory;
  provider: PluginItem['provider'];
  endpoint: string;
  auth_type: PluginItem['auth_type'];
  description: string;
  description_zh: string;
  icon: string;
  configured: boolean;
  tools: ConsumerPluginToolSpec[];
}

function buildConsumerPlugin(spec: ConsumerPluginSpec): PluginItem {
  return {
    id: spec.id,
    name: spec.name,
    name_zh: spec.name_zh,
    category: spec.category,
    provider: spec.provider,
    version: '1.0.0',
    description: spec.description,
    description_zh: spec.description_zh,
    icon: spec.icon,
    is_active: true,
    is_configured: spec.configured,
    auth_type: spec.auth_type,
    config: {
      endpoint: spec.endpoint,
      timeout_ms: 8000,
    },
    metrics: {
      total_calls: 0,
      success_calls: 0,
      error_calls: 0,
      p95_latency_ms: 0,
    },
    tools: spec.tools.map((tool) => ({
      id: tool.id,
      name: tool.name,
      version: '1.0.0',
      description: tool.description,
      category: 'CLOUD',
      input_schema: {
        type: 'object',
        properties: tool.properties,
        required: tool.required,
      },
      output_schema: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          data: { type: 'object' },
        },
      },
      permissions: tool.permissions,
      risk: tool.risk || 'MEDIUM',
      idempotency_mode: 'IDEMPOTENT',
      timeout_ms: 8000,
      retry_policy: { max_retries: 1, backoff_ms: 200 },
      network_targets: [new URL(spec.endpoint, 'http://localhost').hostname].filter((host) => host !== 'localhost'),
      is_active: true,
      is_fake: false,
    })),
  };
}

export interface DomesticMessagePayload {
  platform: 'feishu' | 'dingtalk' | 'wecom';
  target_url?: string;
  secret?: string;
  message_type: 'text' | 'markdown' | 'card' | 'approval_notice';
  title?: string;
  content: string;
  at_users?: string[];
  is_at_all?: boolean;
  metadata?: Record<string, any>;
}

export class PluginRegistry {
  private static plugins: Map<string, PluginItem> = new Map();
  private static secretVault: Map<string, string> = new Map();
  private static persistFilePath: string | null = null;
  public static lastSavedAt: string | null = null;

  static {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    this.seedDefaults();
    if (!isTestProcess) {
      this.persistFilePath = path.resolve(process.cwd(), '.data', 'plugins-wal.json');
      this.loadFromDisk();
    }
  }

  public static getStorageStatus() {
    return {
      status: 'UP',
      type: this.persistFilePath ? 'PERSISTENT_DISK_WAL' : 'IN_MEMORY_TEST_ISOLATED',
      file_path: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : null,
      plugins_count: this.plugins.size,
      last_checkpoint_at: this.lastSavedAt,
    };
  }

  public static loadFromDisk(customPath?: string): void {
    const targetPath = customPath || this.persistFilePath;
    if (!targetPath || !fs.existsSync(targetPath)) return;
    try {
      const raw = fs.readFileSync(targetPath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data !== 'object') return;
      if (Array.isArray(data.plugins)) {
        for (const loaded of data.plugins as PluginItem[]) {
          if (!loaded?.id) continue;
          // Retire the old Google Maps card and keep the Amap integration card
          // aligned with the live Web Service endpoint after upgrades.
          if (loaded.id === 'google_maps_platform') continue;
          if (loaded.id === 'amap_integration') {
            const defaults = this.plugins.get('amap_integration');
            if (defaults) {
              this.plugins.set(loaded.id, {
                ...loaded,
                name: defaults.name,
                name_zh: defaults.name_zh,
                provider: defaults.provider,
                version: defaults.version,
                description: defaults.description,
                description_zh: defaults.description_zh,
                is_configured: true,
                config: {
                  ...(loaded.config || {}),
                  endpoint: defaults.config.endpoint,
                  api_key_ref: defaults.config.api_key_ref,
                },
              });
              continue;
            }
          }
          this.plugins.set(loaded.id, loaded);
        }
      }
      if (data.secretVault && typeof data.secretVault === 'object') {
        for (const [k, v] of Object.entries(data.secretVault)) {
          if (typeof v === 'string') this.secretVault.set(k, v);
        }
      }
      this.lastSavedAt = typeof data.saved_at === 'string' ? data.saved_at : new Date().toISOString();
    } catch {
      // Ignore corrupt WAL
    }
  }

  public static saveToDisk(customPath?: string): void {
    const targetPath = customPath || this.persistFilePath;
    if (!targetPath) return;
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const nowIso = new Date().toISOString();
      const secretsObj: Record<string, string> = {};
      for (const [k, v] of this.secretVault.entries()) secretsObj[k] = v;
      const payload = {
        saved_at: nowIso,
        plugins: Array.from(this.plugins.values()),
        secretVault: secretsObj,
      };
      fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf-8');
      this.lastSavedAt = nowIso;
    } catch {
      // Non-fatal WAL write failure
    }
  }

  public static seedDefaults() {
    // 2. Weather Intelligence Service
    const weatherTools: ToolDefinition[] = [
      {
        id: 'weather_current',
        name: 'Global Real-time Weather Inspector',
        version: '1.1.0',
        description: 'Fetches real-time temperature, meteorological conditions, humidity, and air quality.',
        category: 'CLOUD',
        input_schema: {
          type: 'object',
          properties: {
            city: { type: 'string', description: 'Target city name (e.g. Beijing, New York, Tokyo)' },
            units: { type: 'string', enum: ['metric', 'imperial'] },
          },
          required: ['city'],
        },
        output_schema: {
          type: 'object',
          properties: {
            temperature: { type: 'number' },
            condition: { type: 'string' },
            humidity_percent: { type: 'number' },
            aqi: { type: 'number' },
          },
        },
        permissions: ['WEATHER_READ'],
        risk: 'LOW',
        idempotency_mode: 'IDEMPOTENT',
        timeout_ms: 2000,
        retry_policy: { max_retries: 2, backoff_ms: 100 },
        network_targets: ['api.weather.platform'],
        is_active: true,
        is_fake: false,
      },
      {
        id: 'weather_forecast',
        name: '5-Day Weather Forecast Planner',
        version: '1.1.0',
        description: 'Predicts high/low temperature ranges and weather conditions over a 5-day window.',
        category: 'CLOUD',
        input_schema: {
          type: 'object',
          properties: {
            city: { type: 'string', description: 'City name' },
          },
          required: ['city'],
        },
        output_schema: {
          type: 'object',
          properties: {
            forecast: { type: 'array' },
          },
        },
        permissions: ['WEATHER_READ'],
        risk: 'LOW',
        idempotency_mode: 'IDEMPOTENT',
        timeout_ms: 2000,
        retry_policy: { max_retries: 2, backoff_ms: 100 },
        network_targets: ['api.weather.platform'],
        is_active: true,
        is_fake: false,
      },
    ];

    const weatherPlugin: PluginItem = {
      id: 'global_weather_service',
      name: 'Weather Intelligence Service',
      name_zh: '全球气象与空气质量智能服务',
      category: 'WEATHER',
      provider: 'METEO_SERVICE',
      version: '2.0.1',
      description: 'High-precision meteorological data, real-time climate telemetry, and 5-day predictive forecasts.',
      description_zh: '全球多城市实时气象感知、PM2.5/AQI 空气质量指标以及 5 天气象趋势预测。',
      icon: 'CloudSun',
      is_active: true,
      is_configured: true,
      auth_type: 'API_KEY',
      config: {
        api_key_ref: 'vault://services/meteo/key',
        endpoint: 'https://api.weather.platform/v2',
        timeout_ms: 2500,
      },
      metrics: {
        total_calls: 382,
        success_calls: 382,
        error_calls: 0,
        p95_latency_ms: 42,
        last_called_at: new Date().toISOString(),
      },
      tools: weatherTools,
    };

    // 3. Feishu (飞书 / Lark) Integration
    const feishuTools: ToolDefinition[] = [
      {
        id: 'feishu_bot_notify',
        name: 'Feishu Bot Message & Card Dispatcher',
        version: '2.1.0',
        description: 'Sends rich-text notices, interactive cards, and approval notifications to Feishu channels.',
        category: 'COMMUNICATION',
        input_schema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Notification title' },
            content: { type: 'string', description: 'Markdown or plain text body' },
            message_type: { type: 'string', enum: ['text', 'markdown', 'card', 'approval_notice'] },
            at_users: { type: 'array', items: { type: 'string' } },
          },
          required: ['content'],
        },
        output_schema: {
          type: 'object',
          properties: {
            message_id: { type: 'string' },
            delivered: { type: 'boolean' },
          },
        },
        permissions: ['FEISHU_DISPATCH'],
        risk: 'MEDIUM',
        idempotency_mode: 'AT_LEAST_ONCE',
        timeout_ms: 3000,
        retry_policy: { max_retries: 2, backoff_ms: 200 },
        network_targets: ['open.feishu.cn'],
        is_active: true,
        is_fake: false,
      },
    ];

    const feishuPlugin: PluginItem = {
      id: 'feishu_lark_integration',
      name: 'Feishu / Lark Integration',
      name_zh: '飞书 (Feishu) 企业协同连接器',
      category: 'DOMESTIC_APPS',
      provider: 'FEISHU',
      version: '3.1.0',
      description: 'Feishu group robot webhook, interactive cards, approval notifications with HMAC-SHA256 signature.',
      description_zh: '飞书群机器人 Webhook、互动卡片模版、事件抄送与 HMAC-SHA256 安全加签验证。',
      icon: 'Send',
      is_active: true,
      is_configured: true,
      auth_type: 'HMAC_SHA256',
      config: {
        webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-hook-9876-uuid',
        webhook_secret: 'kSecret_feishu_demo_hash_9182',
        app_id: 'cli_a1b2c3d4e5f6',
        timeout_ms: 3000,
      },
      metrics: {
        total_calls: 89,
        success_calls: 88,
        error_calls: 1,
        p95_latency_ms: 110,
        last_called_at: new Date().toISOString(),
      },
      tools: feishuTools,
    };

    // 4. DingTalk (钉钉) Integration
    const dingtalkTools: ToolDefinition[] = [
      {
        id: 'dingtalk_bot_notify',
        name: 'DingTalk Robot Incident & Card Dispatcher',
        version: 'Web Service v3',
        description: 'Dispatches Markdown alert cards and stream-mode notifications with timestamp signature.',
        category: 'COMMUNICATION',
        input_schema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Alert title' },
            content: { type: 'string', description: 'Markdown alert body' },
            is_at_all: { type: 'boolean' },
          },
          required: ['title', 'content'],
        },
        output_schema: {
          type: 'object',
          properties: {
            errcode: { type: 'number' },
            errmsg: { type: 'string' },
            delivered: { type: 'boolean' },
          },
        },
        permissions: ['DINGTALK_DISPATCH'],
        risk: 'MEDIUM',
        idempotency_mode: 'AT_LEAST_ONCE',
        timeout_ms: 3000,
        retry_policy: { max_retries: 2, backoff_ms: 200 },
        network_targets: ['oapi.dingtalk.com'],
        is_active: true,
        is_fake: false,
      },
    ];

    const dingtalkPlugin: PluginItem = {
      id: 'dingtalk_integration',
      name: 'DingTalk Integration',
      name_zh: '钉钉 (DingTalk) 群告警与智能体通知',
      category: 'DOMESTIC_APPS',
      provider: 'DINGTALK',
      version: '2.4.0',
      description: 'Custom DingTalk robot webhook with timestamp signing, markdown escalation, and stream mode.',
      description_zh: '钉钉群自定义机器人 Webhook、时间戳与密钥加签、Markdown 告警卡片与 Stream 模式。',
      icon: 'BellRing',
      is_active: true,
      is_configured: true,
      auth_type: 'HMAC_SHA256',
      config: {
        webhook_url: 'https://oapi.dingtalk.com/robot/send?access_token=demo_token_8888',
        webhook_secret: 'vault://dingtalk_integration/webhook_secret',
        timeout_ms: 3000,
      },
      metrics: {
        total_calls: 64,
        success_calls: 64,
        error_calls: 0,
        p95_latency_ms: 95,
        last_called_at: new Date().toISOString(),
      },
      tools: dingtalkTools,
    };

    // 5. WeCom (企业微信) Integration
    const wecomTools: ToolDefinition[] = [
      {
        id: 'wecom_bot_notify',
        name: 'WeCom Group Bot Markdown Dispatcher',
        version: '1.5.0',
        description: 'Publishes enterprise markdown cards and incident tickets to WeCom group chats.',
        category: 'COMMUNICATION',
        input_schema: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'WeCom markdown formatted text' },
            mentioned_list: { type: 'array', items: { type: 'string' } },
          },
          required: ['content'],
        },
        output_schema: {
          type: 'object',
          properties: {
            errcode: { type: 'number' },
            delivered: { type: 'boolean' },
          },
        },
        permissions: ['WECOM_DISPATCH'],
        risk: 'MEDIUM',
        idempotency_mode: 'AT_LEAST_ONCE',
        timeout_ms: 3000,
        retry_policy: { max_retries: 2, backoff_ms: 200 },
        network_targets: ['qyapi.weixin.qq.com'],
        is_active: true,
        is_fake: false,
      },
    ];

    const wecomPlugin: PluginItem = {
      id: 'wecom_integration',
      name: 'WeCom (企业微信) Integration',
      name_zh: '企业微信 (WeCom) 群机器人与通知中心',
      category: 'DOMESTIC_APPS',
      provider: 'WECOM',
      version: '2.1.2',
      description: 'WeCom corporate webhook bot, markdown template card, and incident escalation center.',
      description_zh: '企业微信群机器人 Webhook (KEY 配置)、Markdown 图文卡片与工单告警联动。',
      icon: 'MessageSquare',
      is_active: true,
      is_configured: true,
      auth_type: 'WEBHOOK_SECRET',
      config: {
        webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo_key_7777',
        timeout_ms: 3000,
      },
      metrics: {
        total_calls: 112,
        success_calls: 112,
        error_calls: 0,
        p95_latency_ms: 78,
        last_called_at: new Date().toISOString(),
      },
      tools: wecomTools,
    };

    // 6. Amap (高德地图) Integration (Domestic Map Adapter)
    const amapTools: ToolDefinition[] = [
      {
        id: 'amap_geocode',
        name: 'Amap Geocoding & POI Service',
        version: '1.0.0',
        description: 'Domestic Chinese address geocoding and POI search using GCJ-02 coordinates.',
        category: 'CLOUD',
        input_schema: {
          type: 'object',
          properties: {
            address: { type: 'string' },
            city: { type: 'string' },
          },
          required: ['address'],
        },
        output_schema: {
          type: 'object',
          properties: {
            location: { type: 'string' },
            formatted_address: { type: 'string' },
          },
        },
        permissions: ['AMAP_GEOCODE'],
        risk: 'LOW',
        idempotency_mode: 'IDEMPOTENT',
        timeout_ms: 2000,
        retry_policy: { max_retries: 1, backoff_ms: 100 },
        network_targets: ['restapi.amap.com'],
        is_active: true,
        is_fake: false,
      },
    ];

    const amapPlugin: PluginItem = {
      id: 'amap_integration',
      name: 'Amap (高德地图) Service',
      name_zh: '高德地图 (Amap) 国内空间地理插件',
      category: 'MAPS',
      provider: 'AMAP',
      version: 'Web Service v3',
      description: 'Live Amap tiles, GCJ-02 geocoding, nearby POI search, driving routes, and real-time weather.',
      description_zh: '高德实时底图、GCJ-02 地理编码、周边 POI 检索、驾车路径规划与实时天气。',
      icon: 'Compass',
      is_active: true,
      is_configured: true,
      auth_type: 'API_KEY',
      config: {
        api_key_ref: 'env://AMAP_API_KEY',
        endpoint: 'https://restapi.amap.com',
        timeout_ms: 2500,
      },
      metrics: {
        total_calls: 45,
        success_calls: 45,
        error_calls: 0,
        p95_latency_ms: 55,
        last_called_at: new Date().toISOString(),
      },
      tools: amapTools,
    };

    const githubOAuthPlugin: PluginItem = {
      id: 'github_repo_connector',
      name: 'GitHub OAuth 2.0 Connector',
      name_zh: 'GitHub 仓库与工作流 OAuth 2.0 插件',
      category: 'DEVELOPER_OAUTH',
      provider: 'GITHUB',
      version: '2.0.0',
      description: 'Read repositories, pull requests, and workflow runs via GitHub OAuth 2.0 user authorization.',
      description_zh: '通过标准 OAuth 2.0 授权访问 GitHub 仓库、PR 变更与 Actions 构建状态。',
      icon: 'GitBranch',
      is_active: true,
      is_configured: false,
      auth_type: 'OAUTH2',
      config: {
        endpoint: 'https://api.github.com',
        timeout_ms: 4000,
      },
      metrics: {
        total_calls: 0,
        success_calls: 0,
        error_calls: 0,
        p95_latency_ms: 0,
      },
      tools: [
        {
          id: 'github_list_prs',
          name: 'GitHub Read-Only PR Inspector',
          version: '2.0.0',
          description: 'Lists open pull requests and status checks using authorized OAuth 2.0 token.',
          category: 'CODE',
          input_schema: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'owner/repo' },
            },
            required: ['repo'],
          },
          output_schema: {
            type: 'object',
            properties: {
              pull_requests: { type: 'array' },
            },
          },
          permissions: ['TOOL_READ'],
          risk: 'LOW',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 1, backoff_ms: 200 },
          network_targets: ['api.github.com'],
          is_active: true,
          is_fake: false,
        },
      ],
    };

    const slackOAuthPlugin: PluginItem = {
      id: 'slack_workspace',
      name: 'Slack Workspace OAuth 2.0',
      name_zh: 'Slack 工作区 OAuth 2.0 连接器',
      category: 'DEVELOPER_OAUTH',
      provider: 'SLACK',
      version: '2.0.0',
      description: 'Read channels and send approved alert summaries via Slack OAuth 2.0.',
      description_zh: '通过 OAuth 2.0 PKCE 授权连接 Slack 频道并发送已审批告警通知。',
      icon: 'MessageSquare',
      is_active: true,
      is_configured: false,
      auth_type: 'OAUTH2',
      config: {
        endpoint: 'https://slack.com/api',
        timeout_ms: 3500,
      },
      metrics: {
        total_calls: 0,
        success_calls: 0,
        error_calls: 0,
        p95_latency_ms: 0,
      },
      tools: [
        {
          id: 'slack_post_message',
          name: 'Slack Channel Notifier (OAuth2)',
          version: '2.0.0',
          description: 'Posts sanitized incident digests to an authorized Slack channel.',
          category: 'COMMUNICATION',
          input_schema: {
            type: 'object',
            properties: {
              channel: { type: 'string' },
              text: { type: 'string' },
            },
            required: ['channel', 'text'],
          },
          output_schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
            },
          },
          permissions: ['NOTIFY_SEND'],
          risk: 'MEDIUM',
          idempotency_mode: 'AT_LEAST_ONCE',
          timeout_ms: 3500,
          retry_policy: { max_retries: 1, backoff_ms: 200 },
          network_targets: ['slack.com'],
          is_active: true,
          is_fake: false,
        },
      ],
    };

    const alipayPlugin: PluginItem = {
      id: 'alipay_connector',
      name: 'Alipay (支付宝) Merchant & Reconciliation API',
      name_zh: '支付宝开放平台与支付对账网关',
      category: 'PAYMENTS',
      provider: 'ALIPAY',
      version: '3.0.0',
      description: 'Merchant payment creation, order status query, SHA-256 confirmed refund, RSA2 webhook verification, and bill reconciliation.',
      description_zh: '支付宝商户收单下单、交易状态查询、双因子确认退款、签名回调核验与日度资金对账。',
      icon: 'CreditCard',
      is_active: true,
      is_configured: true,
      auth_type: 'HMAC_SHA256',
      config: {
        app_id: '2026000199001024',
        app_secret_ref: 'vault://payments/alipay/private_key',
        endpoint: 'https://openapi.alipay.com/gateway.do',
        timeout_ms: 4000,
      },
      metrics: {
        total_calls: 42,
        success_calls: 42,
        error_calls: 0,
        p95_latency_ms: 95,
        last_called_at: new Date().toISOString(),
      },
      tools: [
        {
          id: 'alipay_create_trade',
          name: 'Alipay Create Merchant Trade',
          version: '3.0.0',
          description: 'Creates a validated Alipay sandbox/live merchant trade order with integer-cents validation and idempotency protection.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string', description: 'Unique merchant order number' },
              total_amount: { type: 'string', description: 'Positive amount with up to 2 decimal places (e.g. 128.50)' },
              subject: { type: 'string', description: 'Order description' },
              currency: { type: 'string', enum: ['CNY', 'USD', 'EUR', 'HKD'] },
            },
            required: ['total_amount', 'subject'],
          },
          output_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              trade_no: { type: 'string' },
              trade_status: { type: 'string' },
            },
          },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'MEDIUM',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 2, backoff_ms: 150 },
          network_targets: ['openapi.alipay.com'],
          is_active: true,
          is_fake: false,
        },
        {
          id: 'alipay_query_trade',
          name: 'Alipay Query Trade Status',
          version: '3.0.0',
          description: 'Queries existing Alipay order status, settlement timestamp, and refund ledger.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string', description: 'Merchant order number to inspect' },
            },
            required: ['out_trade_no'],
          },
          output_schema: { type: 'object', properties: { status: { type: 'string' } } },
          permissions: ['PAYMENT_READ'],
          risk: 'LOW',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 3000,
          retry_policy: { max_retries: 2, backoff_ms: 100 },
          network_targets: ['openapi.alipay.com'],
          is_active: true,
          is_fake: false,
        },
        {
          id: 'alipay_refund_trade',
          name: 'Alipay Refund Order (Plan-Hash Protected)',
          version: '3.0.0',
          description: 'Issues a bounded partial or full refund for a paid Alipay trade with mandatory plan_hash confirmation.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              refund_amount: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['out_trade_no', 'refund_amount'],
          },
          output_schema: { type: 'object', properties: { refund_id: { type: 'string' }, status: { type: 'string' } } },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'HIGH',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 1, backoff_ms: 200 },
          network_targets: ['openapi.alipay.com'],
          is_active: true,
          is_fake: false,
        },
      ],
    };

    const wechatPayPlugin: PluginItem = {
      id: 'wechat_pay_connector',
      name: 'WeChat Pay v3 (微信支付商户网关)',
      name_zh: '微信支付 v3 收单与退款网关',
      category: 'PAYMENTS',
      provider: 'WECHAT_PAY',
      version: '3.1.0',
      description: 'WeChat Pay v3 Native order creation, AEAD-AES-256-GCM callback verification, and bounded refunds.',
      description_zh: '微信支付 v3 Native 下单、AEAD-AES-256-GCM 通知验签与受控退款。',
      icon: 'CreditCard',
      is_active: true,
      is_configured: true,
      auth_type: 'HMAC_SHA256',
      config: {
        app_id: 'wx8800221199334455',
        app_secret_ref: 'vault://payments/wechat_pay/api_v3_key',
        endpoint: 'https://api.mch.weixin.qq.com/v3/pay/transactions/native',
        timeout_ms: 4000,
      },
      metrics: {
        total_calls: 27,
        success_calls: 27,
        error_calls: 0,
        p95_latency_ms: 88,
        last_called_at: new Date().toISOString(),
      },
      tools: [
        {
          id: 'wechat_pay_create_order',
          name: 'WeChat Pay v3 Create Order',
          version: '3.1.0',
          description: 'Creates a WeChat Pay v3 Native payment order with cents-level validation and idempotency protection.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              total_amount: { type: 'string' },
              subject: { type: 'string' },
            },
            required: ['total_amount', 'subject'],
          },
          output_schema: { type: 'object', properties: { code_url: { type: 'string' }, trade_no: { type: 'string' } } },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'MEDIUM',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 2, backoff_ms: 150 },
          network_targets: ['api.mch.weixin.qq.com'],
          is_active: true,
          is_fake: false,
        },
        {
          id: 'wechat_pay_refund',
          name: 'WeChat Pay v3 Refund Order',
          version: '3.1.0',
          description: 'Processes a plan-hash confirmed WeChat Pay v3 refund.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              refund_amount: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['out_trade_no', 'refund_amount'],
          },
          output_schema: { type: 'object', properties: { refund_id: { type: 'string' } } },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'HIGH',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 1, backoff_ms: 200 },
          network_targets: ['api.mch.weixin.qq.com'],
          is_active: true,
          is_fake: false,
        },
      ],
    };

    const stripePlugin: PluginItem = {
      id: 'stripe_payment_connector',
      name: 'Stripe PaymentIntents & Billing',
      name_zh: 'Stripe 国际卡收单与账单对账',
      category: 'PAYMENTS',
      provider: 'STRIPE',
      version: '2026-09-30',
      description: 'Multi-currency Stripe PaymentIntents creation, webhook HMAC-SHA256 verification, and bounded refunds.',
      description_zh: 'Stripe 多币种支付意向创建、Webhook 验签、防重放保护与受控退款。',
      icon: 'CreditCard',
      is_active: true,
      is_configured: true,
      auth_type: 'BEARER_TOKEN',
      config: {
        app_id: 'acct_acme_studio_01',
        api_key_ref: 'vault://payments/stripe/secret_key',
        endpoint: 'https://api.stripe.com/v1/payment_intents',
        timeout_ms: 4000,
      },
      metrics: {
        total_calls: 19,
        success_calls: 19,
        error_calls: 0,
        p95_latency_ms: 112,
        last_called_at: new Date().toISOString(),
      },
      tools: [
        {
          id: 'stripe_create_payment_intent',
          name: 'Stripe Create PaymentIntent',
          version: '2026-09-30',
          description: 'Creates a multi-currency Stripe PaymentIntent with idempotency protection.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              total_amount: { type: 'string' },
              currency: { type: 'string', enum: ['USD', 'EUR', 'HKD', 'CNY'] },
              subject: { type: 'string' },
            },
            required: ['total_amount', 'subject'],
          },
          output_schema: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } } },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'MEDIUM',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 2, backoff_ms: 150 },
          network_targets: ['api.stripe.com'],
          is_active: true,
          is_fake: false,
        },
        {
          id: 'stripe_refund_payment',
          name: 'Stripe Refund PaymentIntent',
          version: '2026-09-30',
          description: 'Refunds a settled Stripe PaymentIntent with mandatory plan_hash confirmation.',
          category: 'CLOUD',
          input_schema: {
            type: 'object',
            properties: {
              out_trade_no: { type: 'string' },
              refund_amount: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['out_trade_no', 'refund_amount'],
          },
          output_schema: { type: 'object', properties: { refund_id: { type: 'string' } } },
          permissions: ['PAYMENT_EXECUTE'],
          risk: 'HIGH',
          idempotency_mode: 'IDEMPOTENT',
          timeout_ms: 4000,
          retry_policy: { max_retries: 1, backoff_ms: 200 },
          network_targets: ['api.stripe.com'],
          is_active: true,
          is_fake: false,
        },
      ],
    };

    // 7. Consumer commerce, railway and city transit connectors
    const consumerPlugins: PluginItem[] = [
      buildConsumerPlugin({
        id: 'meituan_consumer',
        name: 'Meituan Local Life & Delivery',
        name_zh: '美团到店 / 外卖 / 酒旅',
        category: 'DOMESTIC_APPS',
        provider: 'MEITUAN',
        endpoint: 'https://openapi.meituan.com',
        auth_type: 'API_KEY',
        description: 'Search local-life deals, food delivery catalogs, hotel rooms and purchase vouchers through Meituan Open Platform.',
        description_zh: '通过美团开放平台检索到店团购、外卖商家、酒店房型，并在商户授权后下单购买。',
        icon: 'ShoppingBag',
        configured: false,
        tools: [
          {
            id: 'meituan_search_services',
            name: 'Meituan Local Life Search',
            description: 'Search nearby group-buy deals, delivery merchants, or hotel inventory.',
            properties: {
              city: { type: 'string', description: 'City name' },
              keyword: { type: 'string', description: 'Merchant, dish, hotel or category' },
              longitude: { type: 'number' },
              latitude: { type: 'number' },
            },
            required: ['city', 'keyword'],
            permissions: ['MEITUAN_READ'],
            risk: 'LOW',
          },
          {
            id: 'meituan_purchase_voucher',
            name: 'Meituan Voucher Purchase',
            description: 'Purchases a group-buy voucher or delivery order with merchant authorization and an approval gate.',
            properties: {
              deal_id: { type: 'string' },
              quantity: { type: 'number' },
              idempotency_key: { type: 'string' },
            },
            required: ['deal_id', 'quantity', 'idempotency_key'],
            permissions: ['MEITUAN_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'taobao_consumer',
        name: 'Taobao Shopping Connector',
        name_zh: '淘宝商品搜索与下单',
        category: 'DOMESTIC_APPS',
        provider: 'TAOBAO',
        endpoint: 'https://eco.taobao.com/router/rest',
        auth_type: 'API_KEY',
        description: 'Search Taobao/Tmall catalog items and create verified orders through the Taobao Open Platform.',
        description_zh: '通过淘宝开放平台检索淘宝/天猫商品、SKU 与价格，并在卖家授权后创建订单。',
        icon: 'ShoppingBag',
        configured: false,
        tools: [
          {
            id: 'taobao_search_items',
            name: 'Taobao Item Search',
            description: 'Searches Taobao/Tmall products by keyword, price range and category.',
            properties: {
              keyword: { type: 'string' },
              min_price: { type: 'number' },
              max_price: { type: 'number' },
              page: { type: 'number' },
            },
            required: ['keyword'],
            permissions: ['TAOBAO_READ'],
            risk: 'LOW',
          },
          {
            id: 'taobao_create_order',
            name: 'Taobao Order Creation',
            description: 'Creates an order for a selected item/SKU after stock, price and address validation.',
            properties: {
              item_id: { type: 'string' },
              sku_id: { type: 'string' },
              quantity: { type: 'number' },
              address_id: { type: 'string' },
              idempotency_key: { type: 'string' },
            },
            required: ['item_id', 'sku_id', 'quantity', 'address_id', 'idempotency_key'],
            permissions: ['TAOBAO_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'jd_consumer',
        name: 'JD.com Shopping Connector',
        name_zh: '京东商品搜索与下单',
        category: 'DOMESTIC_APPS',
        provider: 'JD',
        endpoint: 'https://api.jd.com/routerjson',
        auth_type: 'API_KEY',
        description: 'Search JD self-operated and marketplace SKUs, check stock, and create orders through JD Open API.',
        description_zh: '通过京东开放 API 检索自营/第三方商品与库存，并在授权后创建订单。',
        icon: 'ShoppingBag',
        configured: false,
        tools: [
          {
            id: 'jd_search_items',
            name: 'JD Product Search',
            description: 'Searches JD products, prices and delivery availability.',
            properties: {
              keyword: { type: 'string' },
              area: { type: 'string', description: 'Delivery area id or city' },
              page: { type: 'number' },
            },
            required: ['keyword'],
            permissions: ['JD_READ'],
            risk: 'LOW',
          },
          {
            id: 'jd_create_order',
            name: 'JD Order Creation',
            description: 'Creates a JD order after stock, address and price validation.',
            properties: {
              sku_id: { type: 'string' },
              quantity: { type: 'number' },
              address_id: { type: 'string' },
              idempotency_key: { type: 'string' },
            },
            required: ['sku_id', 'quantity', 'address_id', 'idempotency_key'],
            permissions: ['JD_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'pdd_consumer',
        name: 'Pinduoduo Shopping Connector',
        name_zh: '拼多多商品搜索与下单',
        category: 'DOMESTIC_APPS',
        provider: 'PDD',
        endpoint: 'https://gw-api.pinduoduo.com/api/router',
        auth_type: 'API_KEY',
        description: 'Search Pinduoduo goods and create group-buy orders through the PDD Open Platform.',
        description_zh: '通过拼多多开放平台检索商品、拼团价格，并在授权后创建拼团订单。',
        icon: 'ShoppingBag',
        configured: false,
        tools: [
          {
            id: 'pdd_search_goods',
            name: 'Pinduoduo Goods Search',
            description: 'Searches Pinduoduo goods, group-buy prices and sales volume.',
            properties: {
              keyword: { type: 'string' },
              page: { type: 'number' },
            },
            required: ['keyword'],
            permissions: ['PDD_READ'],
            risk: 'LOW',
          },
          {
            id: 'pdd_create_order',
            name: 'Pinduoduo Order Creation',
            description: 'Creates a Pinduoduo group-buy order after address and stock validation.',
            properties: {
              goods_id: { type: 'string' },
              sku_id: { type: 'string' },
              quantity: { type: 'number' },
              address_id: { type: 'string' },
              idempotency_key: { type: 'string' },
            },
            required: ['goods_id', 'sku_id', 'quantity', 'address_id', 'idempotency_key'],
            permissions: ['PDD_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'douyin_consumer',
        name: 'Douyin E-commerce Connector',
        name_zh: '抖音电商商品与订单',
        category: 'DOMESTIC_APPS',
        provider: 'DOUYIN',
        endpoint: 'https://openapi-fxg.jinritemai.com',
        auth_type: 'OAUTH2',
        description: 'Search Douyin shop products, live-room SKUs and create orders through Douyin Open Platform.',
        description_zh: '通过抖音开放平台检索店铺商品、直播间 SKU，并在店铺授权后创建订单。',
        icon: 'ShoppingBag',
        configured: false,
        tools: [
          {
            id: 'douyin_search_products',
            name: 'Douyin Product Search',
            description: 'Searches Douyin shop and live-room products with price and stock.',
            properties: {
              keyword: { type: 'string' },
              shop_id: { type: 'string' },
            },
            required: ['keyword'],
            permissions: ['DOUYIN_READ'],
            risk: 'LOW',
          },
          {
            id: 'douyin_create_order',
            name: 'Douyin Order Creation',
            description: 'Creates a Douyin shop order after authorization, address and stock checks.',
            properties: {
              product_id: { type: 'string' },
              sku_id: { type: 'string' },
              quantity: { type: 'number' },
              address_id: { type: 'string' },
              idempotency_key: { type: 'string' },
            },
            required: ['product_id', 'sku_id', 'quantity', 'address_id', 'idempotency_key'],
            permissions: ['DOUYIN_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'personal_wechat_connector',
        name: 'Personal WeChat Hosting & Auto Reply',
        name_zh: '个人微信托管与自动回复',
        category: 'DOMESTIC_APPS',
        provider: 'WECHAT_PERSONAL',
        endpoint: '/api/v1/personal-wechat/inbound',
        auth_type: 'NONE',
        description: 'Hosts a personal WeChat account through a bridge, queues inbound messages and schedules AI replies in the owner\'s tone.',
        description_zh: '通过个人微信桥接托管账号，接收消息队列并由自动调度器生成与本人语气一致的回复。',
        icon: 'MessageCircle',
        configured: true,
        tools: [
          {
            id: 'personal_wechat_read_messages',
            name: 'Personal WeChat Inbox',
            description: 'Reads recent inbound personal WeChat messages and their auto-reply status.',
            properties: { limit: { type: 'number' } },
            required: [],
            permissions: ['WECHAT_PERSONAL_READ'],
            risk: 'MEDIUM',
          },
          {
            id: 'personal_wechat_send_message',
            name: 'Personal WeChat Reply Dispatch',
            description: 'Dispatches a queued reply through the configured personal WeChat bridge with human-visible status.',
            properties: {
              message_id: { type: 'string' },
              thread_id: { type: 'string' },
              text: { type: 'string' },
            },
            required: ['message_id'],
            permissions: ['WECHAT_PERSONAL_SEND'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'rail12306_ticketing',
        name: 'China Railway 12306 Ticketing',
        name_zh: '中国铁路 12306 高铁票',
        category: 'SYSTEM_TOOLS',
        provider: 'RAIL12306',
        endpoint: 'https://kyfw.12306.cn/otn',
        auth_type: 'BEARER_TOKEN',
        description: 'Live remaining-seat search and train schedules. Ticket purchase requires an authorized 12306 account session and human confirmation.',
        description_zh: '实时余票与时刻表查询；购票必须在本人 12306 账号授权、实名乘车人确认并经过人工审批后执行。',
        icon: 'Train',
        configured: false,
        tools: [
          {
            id: 'rail12306_search_tickets',
            name: '12306 Remaining Ticket Search',
            description: 'Queries live remaining tickets for a date, origin and destination station.',
            properties: {
              from_station: { type: 'string', description: 'Station name or telegraph code' },
              to_station: { type: 'string', description: 'Station name or telegraph code' },
              travel_date: { type: 'string', description: 'YYYY-MM-DD' },
              train_type: { type: 'string', description: 'G / D / all' },
            },
            required: ['from_station', 'to_station', 'travel_date'],
            permissions: ['RAIL_READ'],
            risk: 'LOW',
          },
          {
            id: 'rail12306_book_ticket',
            name: '12306 Ticket Purchase',
            description: 'Places a ticket order with an authorized 12306 session after passenger identity and approval checks.',
            properties: {
              train_no: { type: 'string' },
              travel_date: { type: 'string' },
              seat_type: { type: 'string' },
              passenger_ids: { type: 'array' },
              idempotency_key: { type: 'string' },
            },
            required: ['train_no', 'travel_date', 'seat_type', 'passenger_ids', 'idempotency_key'],
            permissions: ['RAIL_ORDER'],
            risk: 'HIGH',
          },
        ],
      }),
      buildConsumerPlugin({
        id: 'city_transit_connector',
        name: 'City Metro & Bus Navigator',
        name_zh: '城市地铁公交查询',
        category: 'SYSTEM_TOOLS',
        provider: 'CITY_TRANSIT',
        endpoint: 'https://restapi.amap.com',
        auth_type: 'API_KEY',
        description: 'Metro/bus route planning, line lookup and station search powered by the live Amap transit service.',
        description_zh: '基于高德实时公交地铁服务提供换乘路线、线路查询与站点检索。',
        icon: 'Bus',
        configured: true,
        tools: [
          {
            id: 'city_transit_plan',
            name: 'Metro & Bus Route Planner',
            description: 'Plans a public-transit route with walking, metro and bus segments.',
            properties: {
              origin: { type: 'string', description: 'longitude,latitude' },
              destination: { type: 'string', description: 'longitude,latitude' },
              city: { type: 'string' },
            },
            required: ['origin', 'destination', 'city'],
            permissions: ['TRANSIT_READ'],
            risk: 'LOW',
          },
          {
            id: 'city_transit_line_search',
            name: 'Bus & Metro Line Search',
            description: 'Looks up bus or metro lines and their stops in a city.',
            properties: {
              line_name: { type: 'string' },
              city: { type: 'string' },
            },
            required: ['line_name', 'city'],
            permissions: ['TRANSIT_READ'],
            risk: 'LOW',
          },
        ],
      }),
    ];
    for (const cp of consumerPlugins) this.plugins.set(cp.id, cp);

    this.plugins.set(amapPlugin.id, amapPlugin);
    this.plugins.set(weatherPlugin.id, weatherPlugin);
    this.plugins.set(feishuPlugin.id, feishuPlugin);
    this.plugins.set(dingtalkPlugin.id, dingtalkPlugin);
    this.plugins.set(wecomPlugin.id, wecomPlugin);
    this.plugins.set(alipayPlugin.id, alipayPlugin);
    this.plugins.set(wechatPayPlugin.id, wechatPayPlugin);
    this.plugins.set(stripePlugin.id, stripePlugin);
    this.plugins.set(githubOAuthPlugin.id, githubOAuthPlugin);
    this.plugins.set(slackOAuthPlugin.id, slackOAuthPlugin);
  }

  public static getAllPlugins(): PluginItem[] {
    return Array.from(this.plugins.values());
  }

  public static getPlugin(id: string): PluginItem | undefined {
    return this.plugins.get(id);
  }

  public static togglePlugin(id: string): boolean {
    const p = this.plugins.get(id);
    if (!p) return false;
    p.is_active = !p.is_active;
    p.tools.forEach((t) => {
      t.is_active = p.is_active;
    });
    this.saveToDisk();
    return true;
  }

  public static updateConfig(id: string, newConfig: Partial<PluginItem['config']>): boolean {
    const p = this.plugins.get(id);
    if (!p) return false;
    const sanitizedConfig: Partial<PluginItem['config']> = { ...newConfig };
    if (
      typeof sanitizedConfig.webhook_secret === 'string' &&
      sanitizedConfig.webhook_secret.trim() &&
      !sanitizedConfig.webhook_secret.startsWith('vault://')
    ) {
      this.secretVault.set(id, sanitizedConfig.webhook_secret.trim());
      sanitizedConfig.webhook_secret = `vault://${id}/webhook_secret`;
    }
    if (
      typeof sanitizedConfig.api_key_ref === 'string' &&
      sanitizedConfig.api_key_ref.trim() &&
      !sanitizedConfig.api_key_ref.startsWith('vault://') &&
      !sanitizedConfig.api_key_ref.startsWith('env://')
    ) {
      this.secretVault.set(id, sanitizedConfig.api_key_ref.trim());
      sanitizedConfig.api_key_ref = `vault://${id}/api_key`;
    }
    p.config = { ...p.config, ...sanitizedConfig };
    p.is_configured = true;
    this.saveToDisk();
    return true;
  }

  public static getAllTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];
    for (const p of this.plugins.values()) {
      if (p.is_active) {
        tools.push(...p.tools);
      }
    }
    return tools;
  }

  public static getPresets(): any[] {
    return [
      {
        id: 'wechat_app_connector',
        name: 'WeChat (微信) Service & MiniApp Connector',
        name_zh: '微信服务号与小程序消息管理',
        category: 'DOMESTIC_APPS',
        provider: 'WECHAT',
        version: '1.2.0',
        description: 'Send template messages, query user OpenID, and manage WeChat Official Account notifications.',
        description_zh: '微信服务号模板消息下发、用户 OpenID 查询与业务通知管理。',
        icon: 'MessageCircle',
        auth_type: 'API_KEY',
        endpoint: 'https://api.weixin.qq.com/cgi-bin/message/template/send',
        tool_id: 'wechat_send_template_msg',
        tool_name: 'WeChat Template Message Dispatcher',
        tool_description: 'Sends automated customer notices and order alerts via WeChat Service Account.',
        risk: 'MEDIUM',
        sample_args: {
          touser: 'oUpF8uMuAJO_M2pxb1Q9zNjWeChat',
          template_id: 'ngqIpbwh8bUfcSsECmogfXbaImm3q_example',
          url: 'https://myapp.com/orders/1024',
          data: { first: '您的高铁退票申请已通过', keyword1: 'G1024', keyword2: '已退款' },
        },
      },
      {
        id: 'qq_bot_connector',
        name: 'QQ Open Platform Guild & Group Bot',
        name_zh: 'QQ 频道与群机器人连接器',
        category: 'DOMESTIC_APPS',
        provider: 'QQ',
        version: '1.0.4',
        description: 'Dispatch notifications, markdown embeds, and interactive cards to QQ channels and groups.',
        description_zh: 'QQ 开放平台机器人消息推送，支持频道子频道与企业 QQ 群消息广播。',
        icon: 'Bot',
        auth_type: 'BEARER_TOKEN',
        endpoint: 'https://api.sgroup.qq.com/channels/{channel_id}/messages',
        tool_id: 'qq_bot_send_msg',
        tool_name: 'QQ Bot Notification Dispatcher',
        tool_description: 'Sends messages to target QQ Guild channel or user group with bot credentials.',
        risk: 'LOW',
        sample_args: {
          channel_id: '1099238821',
          content: '🚀 Nova Atlas: High-speed rail tickets secured for Beijing -> Shanghai',
          msg_type: 'text',
        },
      },
      {
        id: 'meituan_open_connector',
        name: 'Meituan (美团) Merchant & Delivery API',
        name_zh: '美团外卖与生活服务开放平台',
        category: 'DOMESTIC_APPS',
        provider: 'MEITUAN',
        version: '2.0.1',
        description: 'Query merchant orders, verify e-vouchers, and track live takeout delivery rider locations.',
        description_zh: '美团商家外卖订单查询、到店团购券核销与实时骑手配送轨迹追踪。',
        icon: 'ShoppingBag',
        auth_type: 'HMAC_SHA256',
        endpoint: 'https://api-open-cater.meituan.com/waimai/order/query',
        tool_id: 'meituan_order_query',
        tool_name: 'Meituan Order & Voucher Inspector',
        tool_description: 'Queries takeout order fulfillment status and validates group-buying voucher codes.',
        risk: 'MEDIUM',
        sample_args: {
          order_id: 'MT_20261103_889921',
          poi_id: 'poi_shanghai_central_01',
          include_rider_tracking: true,
        },
      },
      {
        id: 'rail12306_connector',
        name: 'China Railway 12306 (中国高铁客运)',
        name_zh: '12306 高铁火车票余票与时刻表',
        category: 'SYSTEM_TOOLS',
        provider: 'RAIL12306',
        version: '3.1.0',
        description: 'Real-time remaining ticket inquiries, train timetables, transfer planning, and station departure boards.',
        description_zh: '全国高铁/动车余票实时检索、经停时刻表排查、中转换乘推荐与候补状态提醒。',
        icon: 'Train',
        auth_type: 'API_KEY',
        endpoint: 'https://kyfw.12306.cn/otn/leftTicket/query',
        tool_id: 'rail12306_search_tickets',
        tool_name: '12306 Train Ticket & Schedule Query',
        tool_description: 'Fetches high-speed train numbers, ticket classes (First/Second/Business), and availability.',
        risk: 'LOW',
        sample_args: {
          from_station: 'BJP (北京)',
          to_station: 'SHH (上海)',
          travel_date: '2026-11-05',
          train_type: 'G_HIGH_SPEED',
        },
      },
      {
        id: 'flight_booking_connector',
        name: 'Civil Aviation Flight Tracker & Booking',
        name_zh: '民航特惠机票预订与航班动态',
        category: 'SYSTEM_TOOLS',
        provider: 'AIRLINE_FLIGHTS',
        version: '2.4.0',
        description: 'Flight live status, delay alerts, low-fare calendar lookup, and boarding gate change broadcasts.',
        description_zh: '国内外航班起降动态、准点率预测、特惠低价机票比价与值机登机口提醒。',
        icon: 'Plane',
        auth_type: 'API_KEY',
        endpoint: 'https://api.aviation-connect.org/v2/flights/search',
        tool_id: 'flight_query_status',
        tool_name: 'Flight Status & Ticket Price Scanner',
        tool_description: 'Scans commercial airline flight routes, current air traffic delays, and seat prices.',
        risk: 'LOW',
        sample_args: {
          departure_code: 'PEK',
          arrival_code: 'SHA',
          flight_date: '2026-11-06',
          airline: 'CA',
        },
      },
      {
        id: 'alipay_connector',
        name: 'Alipay (支付宝) Merchant & Reconciliation API',
        name_zh: '支付宝开放平台与支付交易对账',
        category: 'DOMESTIC_APPS',
        provider: 'ALIPAY',
        version: '3.0.0',
        description: 'Merchant payment creation, refund status query, transaction order reconciliation, and bill download.',
        description_zh: '支付宝商户收单发起、交易退款追溯、日度财务账单对账与资金流水核验。',
        icon: 'CreditCard',
        auth_type: 'HMAC_SHA256',
        endpoint: 'https://openapi.alipay.com/gateway.do',
        tool_id: 'alipay_create_trade',
        tool_name: 'Alipay Payment & Refund Manager',
        tool_description: 'Handles online merchant trade creations, query refund status, and verifies RSA2 signatures.',
        risk: 'HIGH',
        sample_args: {
          out_trade_no: 'ALI_TR_20261103_0019',
          total_amount: '128.50',
          subject: 'Nova Atlas Cloud Quota License',
          product_code: 'FAST_INSTANT_TRADE_PAY',
        },
      },
    ];
  }

  public static createCustomPlugin(input: {
    id?: string;
    name: string;
    name_zh?: string;
    category?: PluginCategory;
    provider?: string;
    version?: string;
    description: string;
    description_zh?: string;
    icon?: string;
    auth_type?: 'API_KEY' | 'WEBHOOK_SECRET' | 'HMAC_SHA256' | 'BEARER_TOKEN' | 'NONE';
    endpoint?: string;
    api_key?: string;
    tool_id: string;
    tool_name?: string;
    tool_description?: string;
    risk?: RiskLevel;
    sample_args?: Record<string, any>;
  }): PluginItem {
    const pluginId = input.id || `custom_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const toolId = input.tool_id || `tool_${pluginId}`;

    let validatedHostname = 'api.external.service';
    let normalizedEndpoint = input.endpoint?.trim() || undefined;
    if (normalizedEndpoint) {
      const urlCheck = validateExternalHttpsUrl(normalizedEndpoint);
      if (urlCheck.valid === false) {
        throw new Error(`Invalid plugin endpoint URL: ${urlCheck.reason}`);
      }
      validatedHostname = urlCheck.url.hostname;
      normalizedEndpoint = urlCheck.url.toString();
    }

    const secretRef = input.api_key?.trim() ? `vault://custom/${pluginId}/key` : undefined;
    if (secretRef && input.api_key?.trim()) {
      this.secretVault.set(pluginId, input.api_key.trim());
    }

    const toolDef: ToolDefinition = {
      id: toolId,
      name: input.tool_name || input.name,
      version: input.version || '1.0.0',
      description: input.tool_description || input.description,
      category: input.category === 'SYSTEM_TOOLS' ? 'SYSTEM' : 'COMMUNICATION',
      input_schema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Target identifier or URL' },
          payload: { type: 'object', description: 'Request payload parameters' },
        },
      },
      output_schema: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          data: { type: 'object' },
        },
      },
      permissions: ['EXECUTE_PLUGIN_TOOL'],
      risk: input.risk || 'LOW',
      idempotency_mode: 'IDEMPOTENT',
      timeout_ms: 5000,
      retry_policy: { max_retries: 2, backoff_ms: 100 },
      network_targets: [validatedHostname],
      is_active: true,
      is_fake: false,
    };

    const pluginItem: PluginItem = {
      id: pluginId,
      name: input.name,
      name_zh: input.name_zh || input.name,
      category: input.category || 'DOMESTIC_APPS',
      provider: (input.provider?.toUpperCase() as any) || 'CUSTOM',
      version: input.version || '1.0.0',
      description: input.description,
      description_zh: input.description_zh || input.description,
      icon: input.icon || 'PlugZap',
      is_active: true,
      is_configured: Boolean(normalizedEndpoint || secretRef || input.auth_type === 'NONE'),
      auth_type: input.auth_type || 'API_KEY',
      config: {
        endpoint: normalizedEndpoint,
        api_key_ref: secretRef,
        timeout_ms: 4000,
      },
      metrics: {
        total_calls: 0,
        success_calls: 0,
        error_calls: 0,
        p95_latency_ms: 60,
      },
      tools: [toolDef],
    };

    this.plugins.set(pluginItem.id, pluginItem);
    this.saveToDisk();
    return pluginItem;
  }

  public static hasStoredSecret(pluginId: string): boolean {
    return this.secretVault.has(pluginId);
  }

  public static deletePlugin(id: string): boolean {
    this.secretVault.delete(id);
    const deleted = this.plugins.delete(id);
    if (deleted) this.saveToDisk();
    return deleted;
  }
}

/**
 * Built-in Weather Service Simulator & Query Handler
 */
export class WeatherEngine {
  private static cityDatabase: Record<string, Omit<WeatherData, 'forecast' | 'updated_at'>> = {
    beijing: {
      city: 'Beijing (北京)',
      country: 'CN',
      temperature: 18,
      temperature_unit: '°C',
      condition: 'Clear & Sunny (晴朗)',
      condition_code: 'SUNNY',
      humidity_percent: 36,
      wind_speed_kmh: 14,
      wind_direction: 'NW',
      pressure_hpa: 1018,
      uv_index: 5,
      air_quality: {
        aqi: 42,
        status: 'EXCELLENT',
        pm2_5: 12,
        pm10: 28,
      },
    },
    shanghai: {
      city: 'Shanghai (上海)',
      country: 'CN',
      temperature: 22,
      temperature_unit: '°C',
      condition: 'Partly Cloudy (多云)',
      condition_code: 'CLOUDY',
      humidity_percent: 68,
      wind_speed_kmh: 18,
      wind_direction: 'SE',
      pressure_hpa: 1014,
      uv_index: 6,
      air_quality: {
        aqi: 55,
        status: 'GOOD',
        pm2_5: 18,
        pm10: 40,
      },
    },
    hangzhou: {
      city: 'Hangzhou (杭州)',
      country: 'CN',
      temperature: 21,
      temperature_unit: '°C',
      condition: 'Light Rain (小雨)',
      condition_code: 'RAIN',
      humidity_percent: 82,
      wind_speed_kmh: 11,
      wind_direction: 'E',
      pressure_hpa: 1012,
      uv_index: 3,
      air_quality: {
        aqi: 38,
        status: 'EXCELLENT',
        pm2_5: 11,
        pm10: 24,
      },
    },
    shenzhen: {
      city: 'Shenzhen (深圳)',
      country: 'CN',
      temperature: 27,
      temperature_unit: '°C',
      condition: 'Sunny & Warm (晴热)',
      condition_code: 'SUNNY',
      humidity_percent: 74,
      wind_speed_kmh: 12,
      wind_direction: 'S',
      pressure_hpa: 1010,
      uv_index: 8,
      air_quality: {
        aqi: 29,
        status: 'EXCELLENT',
        pm2_5: 8,
        pm10: 19,
      },
    },
    tokyo: {
      city: 'Tokyo (东京)',
      country: 'JP',
      temperature: 19,
      temperature_unit: '°C',
      condition: 'Clear Sky (晴)',
      condition_code: 'SUNNY',
      humidity_percent: 48,
      wind_speed_kmh: 15,
      wind_direction: 'N',
      pressure_hpa: 1016,
      uv_index: 5,
      air_quality: {
        aqi: 25,
        status: 'EXCELLENT',
        pm2_5: 7,
        pm10: 15,
      },
    },
    newyork: {
      city: 'New York (纽约)',
      country: 'US',
      temperature: 15,
      temperature_unit: '°C',
      condition: 'Breezy & Overcast (阴有微风)',
      condition_code: 'OVERCAST',
      humidity_percent: 52,
      wind_speed_kmh: 22,
      wind_direction: 'W',
      pressure_hpa: 1013,
      uv_index: 4,
      air_quality: {
        aqi: 34,
        status: 'EXCELLENT',
        pm2_5: 9,
        pm10: 21,
      },
    },
    london: {
      city: 'London (伦敦)',
      country: 'UK',
      temperature: 13,
      temperature_unit: '°C',
      condition: 'Light Drizzle (毛毛雨)',
      condition_code: 'RAIN',
      humidity_percent: 85,
      wind_speed_kmh: 19,
      wind_direction: 'SW',
      pressure_hpa: 1009,
      uv_index: 2,
      air_quality: {
        aqi: 31,
        status: 'EXCELLENT',
        pm2_5: 8,
        pm10: 18,
      },
    },
    paris: {
      city: 'Paris (巴黎)',
      country: 'FR',
      temperature: 16,
      temperature_unit: '°C',
      condition: 'Partly Sunny (晴间多云)',
      condition_code: 'CLOUDY',
      humidity_percent: 59,
      wind_speed_kmh: 14,
      wind_direction: 'NE',
      pressure_hpa: 1015,
      uv_index: 4,
      air_quality: {
        aqi: 40,
        status: 'EXCELLENT',
        pm2_5: 10,
        pm10: 25,
      },
    },
    singapore: {
      city: 'Singapore (新加坡)',
      country: 'SG',
      temperature: 30,
      temperature_unit: '°C',
      condition: 'Tropical Thunderstorm (热带雷阵雨)',
      condition_code: 'THUNDERSTORM',
      humidity_percent: 88,
      wind_speed_kmh: 16,
      wind_direction: 'SW',
      pressure_hpa: 1008,
      uv_index: 9,
      air_quality: {
        aqi: 45,
        status: 'EXCELLENT',
        pm2_5: 12,
        pm10: 26,
      },
    },
  };

  public static queryWeather(cityQuery: string, units: 'metric' | 'imperial' = 'metric'): WeatherData {
    const normalizedKey = cityQuery.toLowerCase().replace(/[^a-z]/g, '');
    let matchedKey = Object.keys(this.cityDatabase).find((k) => normalizedKey.includes(k) || k.includes(normalizedKey));
    if (!matchedKey) {
      matchedKey = 'beijing';
    }

    const base = this.cityDatabase[matchedKey];
    let temp = base.temperature;
    let tempUnit: '°C' | '°F' = '°C';

    if (units === 'imperial') {
      temp = Math.round((temp * 9) / 5 + 32);
      tempUnit = '°F';
    }

    const days = ['Today', 'Tomorrow', 'Day 3', 'Day 4', 'Day 5'];
    const forecast = days.map((day, idx) => ({
      day,
      temp_high: temp + (idx % 2 === 0 ? 2 : 1),
      temp_low: temp - (idx % 2 === 0 ? 5 : 4),
      condition: idx === 2 ? 'Scattered Showers' : base.condition,
    }));

    return {
      ...base,
      temperature: temp,
      temperature_unit: tempUnit,
      forecast,
      updated_at: new Date().toISOString(),
    };
  }
}

/**
 * Domestic App Dispatcher (Feishu, DingTalk, WeCom)
 */
function appendQuery(raw: string, params: Record<string, string>): string {
  try {
    const url = new URL(raw);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  } catch {
    return raw;
  }
}

export class DomesticAppDispatcher {
  public static async dispatch(payload: DomesticMessagePayload): Promise<{
    success: boolean;
    platform: string;
    message_id: string;
    timestamp: string;
    signature_verified: boolean;
    sanitized_preview: Record<string, any>;
    http_status?: number;
    error?: string;
  }> {
    const timestamp = Date.now().toString();
    const messageId = `msg_${payload.platform}_${timestamp}_${Math.random().toString(36).substring(2, 7)}`;

    let signatureVerified = false;
    let outboundPayload: Record<string, any> = {};
    let targetUrl = String(payload.target_url || '').trim();
    let requestUrl = targetUrl;

    switch (payload.platform) {
      case 'feishu': {
        const text = DataSanitizer.sanitizeString(payload.content);
        outboundPayload = {
          msg_type: payload.message_type === 'card' || payload.message_type === 'approval_notice' ? 'interactive' : 'text',
          content: { text },
          card: {
            config: { wide_screen_mode: true },
            header: {
              title: { tag: 'plain_text', content: payload.title || 'Nova Atlas 事件通知' },
              template: payload.message_type === 'approval_notice' ? 'orange' : 'blue',
            },
            elements: [
              { tag: 'div', text: { tag: 'lark_md', content: `**正文内容:**\n${text}` } },
              { tag: 'hr' },
              { tag: 'note', elements: [{ tag: 'plain_text', content: '来源: Nova Atlas' }] },
            ],
          },
        };
        if (!outboundPayload.msg_type || outboundPayload.msg_type === 'text') {
          delete outboundPayload.card;
        } else {
          delete outboundPayload.content;
        }
        if (payload.secret) {
          const signBase = `${timestamp}\n${payload.secret}`;
          outboundPayload.sign = crypto.createHmac('sha256', signBase).update('').digest('base64');
          outboundPayload.timestamp = timestamp;
          signatureVerified = true;
        }
        break;
      }

      case 'dingtalk': {
        outboundPayload = {
          msgtype: 'markdown',
          markdown: {
            title: payload.title || '钉钉智能体预警',
            text: `### ${payload.title || '钉钉智能体预警'}\n\n${DataSanitizer.sanitizeString(payload.content)}\n\n> 来源: Nova Atlas 自动化控制面`,
          },
          at: { atMobiles: payload.at_users || [], isAtAll: payload.is_at_all || false },
        };
        if (payload.secret) {
          const signBase = `${timestamp}\n${payload.secret}`;
          const sign = crypto.createHmac('sha256', payload.secret).update(signBase).digest('base64');
          requestUrl = appendQuery(targetUrl, { timestamp, sign });
          signatureVerified = true;
        }
        break;
      }

      case 'wecom': {
        outboundPayload = {
          msgtype: 'markdown',
          markdown: {
            content: `**【企业微信群告警】${payload.title || '系统事件'}**\n>${DataSanitizer.sanitizeString(payload.content)}\n> 级别: INFO`,
          },
          mentioned_list: payload.at_users || [],
        };
        break;
      }
    }

    if (!targetUrl) {
      return {
        success: false,
        platform: payload.platform,
        message_id: messageId,
        timestamp: new Date().toISOString(),
        signature_verified: signatureVerified,
        sanitized_preview: outboundPayload,
        error: 'DOMESTIC_TARGET_URL_REQUIRED',
      };
    }
    if (!targetUrl.startsWith('https://')) {
      return {
        success: false,
        platform: payload.platform,
        message_id: messageId,
        timestamp: new Date().toISOString(),
        signature_verified: signatureVerified,
        sanitized_preview: outboundPayload,
        error: 'DOMESTIC_TARGET_URL_MUST_BE_HTTPS',
      };
    }
    const urlCheck = validateExternalHttpsUrl(targetUrl);
    if (!urlCheck.valid) {
      return {
        success: false,
        platform: payload.platform,
        message_id: messageId,
        timestamp: new Date().toISOString(),
        signature_verified: signatureVerified,
        sanitized_preview: outboundPayload,
        error: `DOMESTIC_TARGET_URL_REJECTED:${urlCheck.valid ? '' : urlCheck.reason}`,
      };
    }

    try {
      const response = await fetch(requestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(outboundPayload),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await response.text();
      let remote: any = {};
      try {
        remote = text ? JSON.parse(text) : {};
      } catch {
        remote = { raw: text.slice(0, 200) };
      }
      const remoteCode = remote.errcode ?? remote.code ?? remote.StatusCode ?? 0;
      const remoteOk = response.ok && (remoteCode === 0 || remoteCode === '0');
      return {
        success: remoteOk,
        platform: payload.platform,
        message_id: String(remote.data?.message_id || remote.data?.msgid || remote.msgid || messageId),
        timestamp: new Date().toISOString(),
        signature_verified: signatureVerified,
        sanitized_preview: outboundPayload,
        http_status: response.status,
        error: remoteOk ? undefined : `DOMESTIC_PROVIDER_ERROR:${remote.msg || remote.errmsg || remote.message || response.status}`,
      };
    } catch (err: any) {
      return {
        success: false,
        platform: payload.platform,
        message_id: messageId,
        timestamp: new Date().toISOString(),
        signature_verified: signatureVerified,
        sanitized_preview: outboundPayload,
        error: `DOMESTIC_DISPATCH_FAILED:${String(err?.message || err).slice(0, 200)}`,
      };
    }
  }
}
