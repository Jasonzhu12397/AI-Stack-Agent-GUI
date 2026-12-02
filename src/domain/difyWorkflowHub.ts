import { load as yamlLoad, dump as yamlDump, JSON_SCHEMA } from 'js-yaml';
import { Principal, WorkflowDefinition, WorkflowEdge, WorkflowNode } from '../contracts/types';
import { DAGValidator } from './dagValidator';

export interface DifyHubTemplateMeta {
  id: string;
  repo_path: string;
  category: 'data-analysis' | 'image-generation' | 'text-processing' | 'vision' | 'community';
  category_zh: string;
  name: string;
  name_zh: string;
  description: string;
  description_zh: string;
  language: 'zh' | 'en';
  tags: string[];
  github_url: string;
  raw_url: string;
}

const CURATED_DIFYHUB_TEMPLATES: DifyHubTemplateMeta[] = [
  {
    id: 'difyhub_smart_chart_cn',
    repo_path: 'data-analysis/smart-chart-generator-cn/workflow.yml',
    category: 'data-analysis',
    category_zh: '数据分析',
    name: 'Smart Chart Generator (CN)',
    name_zh: '智能图表生成助手',
    description: 'Extracts uploaded spreadsheets/documents and generates interactive ECharts / Mermaid charts via LLM.',
    description_zh: '解析上传的表格或文档数据，通过大模型自动分析并生成可视化图表配置。',
    language: 'zh',
    tags: ['Dify DSL', 'Document Extractor', 'LLM', 'Data Visualization'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/data-analysis/smart-chart-generator-cn',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/data-analysis/smart-chart-generator-cn/workflow.yml',
  },
  {
    id: 'difyhub_smart_chart_en',
    repo_path: 'data-analysis/smart-chart-generator-en/workflow.yml',
    category: 'data-analysis',
    category_zh: '数据分析',
    name: 'Smart Chart Generator (EN)',
    name_zh: '智能图表生成助手 (英文版)',
    description: 'English workflow from difyhub/workflows for automated tabular extraction and chart synthesis.',
    description_zh: 'difyhub/workflows 英文版表格抽取与图表生成工作流。',
    language: 'en',
    tags: ['Dify DSL', 'Charts', 'Analytics'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/data-analysis/smart-chart-generator-en',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/data-analysis/smart-chart-generator-en/workflow.yml',
  },
  {
    id: 'difyhub_text_to_sql_cn',
    repo_path: 'data-analysis/text-to-sql-cn/workflow.yml',
    category: 'data-analysis',
    category_zh: '数据分析',
    name: 'Text-to-SQL Assistant (CN)',
    name_zh: 'Text-to-SQL 中文数据库查询助手',
    description: 'Translates natural-language analytics questions into parameterized SQL queries with schema validation.',
    description_zh: '根据数据库 Schema 将中文自然语言问题转换为安全 SQL 并解释查询结果。',
    language: 'zh',
    tags: ['Dify DSL', 'SQL', 'Code', 'LLM'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/data-analysis/text-to-sql-cn',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/data-analysis/text-to-sql-cn/workflow.yml',
  },
  {
    id: 'difyhub_text_to_sql_en',
    repo_path: 'data-analysis/text-to-sql-en/workflow.yml',
    category: 'data-analysis',
    category_zh: '数据分析',
    name: 'Text-to-SQL Assistant (EN)',
    name_zh: 'Text-to-SQL 英文查询助手',
    description: 'Natural-language to SQL generation and validation pipeline.',
    description_zh: '英文自然语言转 SQL 与校验工作流。',
    language: 'en',
    tags: ['Dify DSL', 'SQL', 'Analytics'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/data-analysis/text-to-sql-en',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/data-analysis/text-to-sql-en/workflow.yml',
  },
  {
    id: 'difyhub_flux_painter_cn',
    repo_path: 'image-generation/flux-painter-cn/workflow.yml',
    category: 'image-generation',
    category_zh: '图像生成',
    name: 'Flux AI Painter (CN)',
    name_zh: 'Flux 提示词优化与图像生成工作流',
    description: 'Expands Chinese creative prompts into high-detail Flux prompts and invokes the image generation tool.',
    description_zh: '将中文创意描述扩写为 Flux 英文高精度提示词并调用生图工具输出图像。',
    language: 'zh',
    tags: ['Dify DSL', 'Flux', 'Prompt Engineering', 'Tool'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/image-generation/flux-painter-cn',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/image-generation/flux-painter-cn/workflow.yml',
  },
  {
    id: 'difyhub_flux_painter_en',
    repo_path: 'image-generation/flux-painter-en/workflow.yml',
    category: 'image-generation',
    category_zh: '图像生成',
    name: 'Flux AI Painter (EN)',
    name_zh: 'Flux 图像生成工作流 (英文版)',
    description: 'English Flux prompt refinement and generation workflow.',
    description_zh: '英文版 Flux 提示词优化与图像生成工作流。',
    language: 'en',
    tags: ['Dify DSL', 'Flux', 'Image'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/image-generation/flux-painter-en',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/image-generation/flux-painter-en/workflow.yml',
  },
  {
    id: 'difyhub_summarizer_cn',
    repo_path: 'text-processing/basic-text-summarizer-cn/workflow.yml',
    category: 'text-processing',
    category_zh: '文本处理',
    name: 'Basic Text Summarizer (CN)',
    name_zh: '基础长文本结构化摘要工作流',
    description: 'Extracts uploaded text/documents, branches by length, and generates structured executive summaries.',
    description_zh: '提取文档或长文本内容，按条件分支总结要点并输出结构化摘要。',
    language: 'zh',
    tags: ['Dify DSL', 'Summarization', 'If-Else', 'LLM'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/text-processing/basic-text-summarizer-cn',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/text-processing/basic-text-summarizer-cn/workflow.yml',
  },
  {
    id: 'difyhub_summarizer_en',
    repo_path: 'text-processing/basic-text-summarizer-en/workflow.yml',
    category: 'text-processing',
    category_zh: '文本处理',
    name: 'Basic Text Summarizer (EN)',
    name_zh: '基础文本摘要工作流 (英文版)',
    description: 'English document extraction and structured summarization DAG.',
    description_zh: '英文长文本抽取与摘要工作流。',
    language: 'en',
    tags: ['Dify DSL', 'Summarization'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/text-processing/basic-text-summarizer-en',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/text-processing/basic-text-summarizer-en/workflow.yml',
  },
  {
    id: 'difyhub_image_rec_cn',
    repo_path: 'vision/image-recognition-cn/workflow.yml',
    category: 'vision',
    category_zh: '视觉理解',
    name: 'Image Recognition (CN)',
    name_zh: '多模态图像识别与结构化解析工作流',
    description: 'Analyzes uploaded images using vision-capable LLMs to extract objects, OCR text, and scene context.',
    description_zh: '基于多模态大模型对上传图片进行物体识别、OCR 文本提取与场景分析。',
    language: 'zh',
    tags: ['Dify DSL', 'Vision', 'OCR', 'Multimodal'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/vision/image-recognition-cn',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/vision/image-recognition-cn/workflow.yml',
  },
  {
    id: 'difyhub_image_rec_en',
    repo_path: 'vision/image-recognition-en/workflow.yml',
    category: 'vision',
    category_zh: '视觉理解',
    name: 'Image Recognition (EN)',
    name_zh: '多模态图像识别 (英文版)',
    description: 'English vision recognition and captioning DAG.',
    description_zh: '英文多模态图像识别工作流。',
    language: 'en',
    tags: ['Dify DSL', 'Vision'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/vision/image-recognition-en',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/vision/image-recognition-en/workflow.yml',
  },
  {
    id: 'difyhub_smart_recipe',
    repo_path: 'vision/smart-recipe-recognition/workflow.yml',
    category: 'vision',
    category_zh: '视觉理解',
    name: 'Smart Recipe Recognition',
    name_zh: '智能菜谱识别与营养分析工作流',
    description: 'Identifies dishes and ingredients from food photos and recommends step-by-step recipes.',
    description_zh: '通过菜品图片识别食材与做法，自动生成详细菜谱步骤与热量估算。',
    language: 'zh',
    tags: ['Dify DSL', 'Vision', 'Recipe', 'LLM'],
    github_url: 'https://github.com/difyhub/workflows/tree/main/vision/smart-recipe-recognition',
    raw_url: 'https://raw.githubusercontent.com/difyhub/workflows/main/vision/smart-recipe-recognition/workflow.yml',
  },
];

const SAFE_REPO_PATH_REGEX = /^[a-zA-Z0-9/_-]+\.(ya?ml|dsl|json)$/;

export function isValidDifyRepoPath(repoPath: string): boolean {
  if (!repoPath || repoPath.includes('..') || repoPath.startsWith('/')) return false;
  return SAFE_REPO_PATH_REGEX.test(repoPath);
}

function buildFallbackDslYaml(meta: DifyHubTemplateMeta): string {
  const doc = {
    app: {
      name: meta.name_zh,
      description: meta.description_zh,
      icon: '🤖',
      mode: 'workflow',
    },
    kind: 'app',
    version: '0.4.0',
    workflow: {
      graph: {
        nodes: [
          {
            id: 'start_node',
            position: { x: 80, y: 200 },
            data: { type: 'start', title: '开始输入', variables: [{ variable: 'query', type: 'paragraph', required: true }] },
          },
          {
            id: 'prep_node',
            position: { x: 320, y: 200 },
            data: {
              type: meta.category === 'data-analysis' ? 'document-extractor' : meta.category === 'image-generation' ? 'code' : 'template-transform',
              title: meta.category === 'data-analysis' ? '数据/文档解析' : '上下文预处理',
            },
          },
          {
            id: 'llm_node',
            position: { x: 580, y: 200 },
            data: {
              type: 'llm',
              title: `${meta.name_zh} · 核心推理`,
              model: { provider: 'auto', name: 'auto-intent-router' },
            },
          },
          {
            id: 'end_node',
            position: { x: 860, y: 200 },
            data: { type: 'end', title: '输出最终结果' },
          },
        ],
        edges: [
          { id: 'e_1', source: 'start_node', target: 'prep_node' },
          { id: 'e_2', source: 'prep_node', target: 'llm_node' },
          { id: 'e_3', source: 'llm_node', target: 'end_node' },
        ],
      },
    },
  };
  return yamlDump(doc, { noRefs: true });
}

function mapDifyNodeType(difyType: string): WorkflowNode['type'] {
  const t = (difyType || '').toLowerCase();
  if (t === 'start') return 'START';
  if (t === 'end' || t === 'answer') return 'END';
  if (t === 'llm' || t === 'question-classifier') return 'LLM';
  if (t === 'if-else') return 'CONDITION';
  if (t === 'human-approval' || t === 'human_approval') return 'HUMAN_APPROVAL';
  return 'TOOL';
}

export async function fetchDifyHubCatalog(opts: {
  liveSync?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ templates: DifyHubTemplateMeta[]; syncedFromGithub: boolean; repoUrl: string }> {
  const repoUrl = 'https://github.com/difyhub/workflows';
  if (!opts.liveSync) {
    return { templates: CURATED_DIFYHUB_TEMPLATES, syncedFromGithub: false, repoUrl };
  }

  const doFetch = opts.fetchImpl || fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const resp = await doFetch('https://api.github.com/repos/difyhub/workflows/git/trees/main?recursive=1', {
      headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'AI-Agent-Stack-Workspace' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { templates: CURATED_DIFYHUB_TEMPLATES, syncedFromGithub: false, repoUrl };
    }
    const json: any = await resp.json();
    const tree = Array.isArray(json?.tree) ? json.tree : [];
    const byPath = new Map(CURATED_DIFYHUB_TEMPLATES.map((t) => [t.repo_path, t]));
    const result: DifyHubTemplateMeta[] = [...CURATED_DIFYHUB_TEMPLATES];

    for (const item of tree) {
      const p = String(item?.path || '');
      if (!isValidDifyRepoPath(p) || p.startsWith('.github/')) continue;
      if (!byPath.has(p)) {
        const parts = p.split('/');
        const rawCategory = parts[0] || 'community';
        const folderName = parts.length >= 2 ? parts[parts.length - 2] : p;
        const category = (['data-analysis', 'image-generation', 'text-processing', 'vision'].includes(rawCategory)
          ? rawCategory
          : 'community') as DifyHubTemplateMeta['category'];
        result.push({
          id: `difyhub_${folderName.replace(/[^a-zA-Z0-9_]/g, '_')}`,
          repo_path: p,
          category,
          category_zh:
            category === 'data-analysis'
              ? '数据分析'
              : category === 'image-generation'
                ? '图像生成'
                : category === 'text-processing'
                  ? '文本处理'
                  : category === 'vision'
                    ? '视觉理解'
                    : '社区模板',
          name: folderName,
          name_zh: folderName,
          description: `Community workflow synced from difyhub/workflows (${p})`,
          description_zh: `从 GitHub difyhub/workflows 同步的工作流模板 (${p})`,
          language: folderName.endsWith('-en') ? 'en' : 'zh',
          tags: ['Dify DSL', 'GitHub Live'],
          github_url: `https://github.com/difyhub/workflows/blob/main/${p}`,
          raw_url: `https://raw.githubusercontent.com/difyhub/workflows/main/${p}`,
        });
      }
    }

    return { templates: result, syncedFromGithub: true, repoUrl };
  } catch {
    return { templates: CURATED_DIFYHUB_TEMPLATES, syncedFromGithub: false, repoUrl };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchDifyHubTemplateYaml(
  repoPath: string,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<{ yamlText: string; source: 'github_raw' | 'offline_mirror'; meta?: DifyHubTemplateMeta }> {
  if (!isValidDifyRepoPath(repoPath)) {
    throw new Error('INVALID_TEMPLATE_PATH: Only safe relative .yml/.yaml/.dsl/.json paths are allowed.');
  }

  const meta = CURATED_DIFYHUB_TEMPLATES.find((t) => t.repo_path === repoPath);
  const doFetch = opts.fetchImpl || fetch;
  const rawUrl = `https://raw.githubusercontent.com/difyhub/workflows/main/${repoPath}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await doFetch(rawUrl, {
      headers: { 'User-Agent': 'AI-Agent-Stack-Workspace' },
      signal: controller.signal,
    });
    if (resp.ok) {
      const text = await resp.text();
      if (text && text.trim().length > 20) {
        return { yamlText: text, source: 'github_raw', meta };
      }
    }
  } catch {
    // fallback below if network unreachable
  } finally {
    clearTimeout(timeout);
  }

  if (meta) {
    return { yamlText: buildFallbackDslYaml(meta), source: 'offline_mirror', meta };
  }
  throw new Error(`Unable to fetch template '${repoPath}' from GitHub raw.`);
}

export function parseDifyDslToWorkflow(
  dslText: string,
  principal: Principal,
  opts: { sourcePath?: string; customName?: string } = {},
): {
  workflow: WorkflowDefinition;
  validation: ReturnType<typeof DAGValidator.validate>;
  metadata: {
    dify_version: string;
    app_mode: string;
    original_node_types: Record<string, string>;
    source_repo: string;
    source_path?: string;
  };
} {
  if (!dslText || dslText.trim().length < 10) {
    throw new Error('Dify DSL content is empty.');
  }
  if (dslText.length > 512_000) {
    throw new Error('Dify DSL exceeds 512KB maximum allowed size.');
  }

  const parsed = yamlLoad(dslText, { schema: JSON_SCHEMA }) as any;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Parsed Dify DSL must be a YAML or JSON object.');
  }

  const appMeta = parsed.app || {};
  const graph = parsed.workflow?.graph || parsed.graph || {};
  const rawNodes: any[] = Array.isArray(graph.nodes) ? graph.nodes : [];
  const rawEdges: any[] = Array.isArray(graph.edges) ? graph.edges : [];

  if (rawNodes.length === 0) {
    throw new Error('Dify DSL does not contain workflow.graph.nodes.');
  }

  // Filter out non-executable Dify sticky-note annotations ('custom-note')
  const executableRawNodes = rawNodes.filter((n) => {
    const nt = String(n?.data?.type || n?.type || '').toLowerCase();
    return nt !== 'custom-note';
  });

  const originalNodeTypes: Record<string, string> = {};
  const nodeIds = new Set<string>();
  const nodes: WorkflowNode[] = executableRawNodes.map((n, idx) => {
    const id = String(n?.id || `node_${idx + 1}`);
    nodeIds.add(id);
    const difyType = String(n?.data?.type || n?.type || 'tool');
    originalNodeTypes[id] = difyType;
    const mappedType = mapDifyNodeType(difyType);

    const pos = n?.position || {};
    return {
      id,
      name: String(n?.data?.title || n?.title || `${difyType} (${id})`),
      type: mappedType,
      config: {
        dify_type: difyType,
        model_id: n?.data?.model?.name || (mappedType === 'LLM' ? 'auto' : undefined),
        model_provider: n?.data?.model?.provider,
        tool_id: difyType === 'tool' ? n?.data?.tool_name || n?.data?.provider_name || 'dify_tool' : difyType,
        variables: n?.data?.variables,
        prompt_preview: Array.isArray(n?.data?.prompt_template)
          ? String(n.data.prompt_template[0]?.text || '').slice(0, 240)
          : undefined,
      },
      position: {
        x: Number.isFinite(Number(pos.x)) ? Number(pos.x) : 80 + idx * 240,
        y: Number.isFinite(Number(pos.y)) ? Number(pos.y) : 160,
      },
    };
  });

  const edges: WorkflowEdge[] = rawEdges
    .filter((e) => nodeIds.has(String(e?.source)) && nodeIds.has(String(e?.target)))
    .map((e, idx) => ({
      id: String(e?.id || `edge_${idx + 1}`),
      source: String(e.source),
      target: String(e.target),
      condition_label: e?.sourceHandle && e.sourceHandle !== 'source' ? String(e.sourceHandle) : undefined,
    }));

  const validation = DAGValidator.validate(nodes, edges);
  const nowIso = new Date().toISOString();
  const wfName =
    opts.customName?.trim() ||
    String(appMeta.name || '').trim() ||
    (opts.sourcePath ? opts.sourcePath.split('/').slice(-2, -1)[0] : 'Imported Dify Workflow');

  const startNode = executableRawNodes.find((n) => String(n?.data?.type || '').toLowerCase() === 'start');
  const startVars: any[] = Array.isArray(startNode?.data?.variables) ? startNode.data.variables : [];
  const inputProps: Record<string, any> = {};
  for (const v of startVars) {
    if (v?.variable) {
      inputProps[String(v.variable)] = {
        type: v.type === 'number' ? 'number' : 'string',
        description: String(v.label || v.variable),
      };
    }
  }
  if (Object.keys(inputProps).length === 0) {
    inputProps.query = { type: 'string', description: 'Workflow input payload' };
  }

  const wf: WorkflowDefinition = {
    id: `wf_dify_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name: wfName,
    description:
      String(appMeta.description || '').trim() ||
      `Imported Dify DSL workflow${opts.sourcePath ? ` from difyhub/workflows (${opts.sourcePath})` : ''}.`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    current_draft: {
      nodes,
      edges,
      input_schema: { type: 'object', properties: inputProps },
      output_schema: { type: 'object', properties: { result: { type: 'string' } } },
      timeout_seconds: 120,
    },
    published_versions: [],
    created_at: nowIso,
    updated_at: nowIso,
  };

  return {
    workflow: wf,
    validation,
    metadata: {
      dify_version: String(parsed.version || '0.4.0'),
      app_mode: String(appMeta.mode || 'workflow'),
      original_node_types: originalNodeTypes,
      source_repo: 'https://github.com/difyhub/workflows',
      source_path: opts.sourcePath,
    },
  };
}

export function exportWorkflowToDifyDsl(wf: WorkflowDefinition): string {
  const reverseType = (n: WorkflowNode): string => {
    if (typeof n.config?.dify_type === 'string' && n.config.dify_type) {
      return n.config.dify_type;
    }
    switch (n.type) {
      case 'START':
        return 'start';
      case 'END':
        return 'end';
      case 'LLM':
        return 'llm';
      case 'CONDITION':
        return 'if-else';
      case 'HUMAN_APPROVAL':
        return 'human-approval';
      default:
        return 'tool';
    }
  };

  const doc = {
    app: {
      name: wf.name,
      description: wf.description,
      icon: '🤖',
      icon_background: '#FFEAD5',
      mode: 'workflow',
      use_icon_as_answer_icon: false,
    },
    kind: 'app',
    version: '0.4.0',
    workflow: {
      conversation_variables: [],
      environment_variables: [],
      graph: {
        nodes: wf.current_draft.nodes.map((n) => ({
          id: n.id,
          type: 'custom',
          position: n.position,
          data: {
            type: reverseType(n),
            title: n.name,
            ...(n.config?.model_id ? { model: { provider: n.config.model_provider || 'auto', name: n.config.model_id } } : {}),
            ...(n.config?.tool_id ? { tool_name: n.config.tool_id } : {}),
          },
        })),
        edges: wf.current_draft.edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.condition_label || 'source',
          targetHandle: 'target',
          type: 'custom',
        })),
      },
    },
  };

  return yamlDump(doc, { noRefs: true });
}
