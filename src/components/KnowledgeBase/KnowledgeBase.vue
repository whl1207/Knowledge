<!-- KnowledgeBase.vue — 知识库 / 学习共用模块壳（原 knowRAG.vue + learning.vue 合并） -->
<script setup lang="ts">
import { aikmDsh, aikmIpc } from '@/lib/aikmIpc'
defineOptions({ name: 'Knowledge' })
import {onMounted,onBeforeUnmount,onActivated,onDeactivated,ref, nextTick,computed, watch, reactive, toRaw, defineAsyncComponent} from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as kbAi from '@/shared/kbAiClient'
import type { KbModelSpec, KbProvider } from '@/shared/kbAiClient'
import block_md from '@/components/block_md.vue'
import testManager from '@/components/KnowledgeBase/knowledge/testManager.vue'
import configManager from '@/components/KnowledgeBase/knowledge/configManager.vue'

import OntologyViewer from '@/components/KnowledgeBase/knowledge/OntologyViewer.vue'
import questionView from '@/components/KnowledgeBase/knowledge/questionView.vue'
import sliceView from '@/components/KnowledgeBase/knowledge/sliceView.vue'
import fileView from '@/components/KnowledgeBase/knowledge/fileView.vue'
import cardView from '@/components/KnowledgeBase/knowledge/cardView.vue'
import reviewView from '@/components/KnowledgeBase/knowledge/reviewView.vue'
import ModuleNav from '@/components/KnowledgeBase/shell/ModuleNav.vue'
import SectionListPage from '@/components/KnowledgeBase/shell/SectionListPage.vue'
import KbGraphPreview from '@/components/KnowledgeBase/shell/KbGraphPreview.vue'
import KbWikiView from '@/components/KnowledgeBase/KbWikiView.vue'
import KbProcessingPanel from '@/components/KnowledgeBase/KbProcessingPanel.vue'
import type { NavGroup } from '@/components/KnowledgeBase/shell/moduleNavTypes'
import { getKbProcessingStatus, reportKbProcessingStatus } from '@/services/kbProcessing'
import { addCustomWikiPage, copyKbWikiState, exportKbWikiState, getWikiOverride, importKbWikiState } from '@/services/kbWiki'
import { compileMissingKbWikiPages } from '@/services/kbWikiCompile'
import { generateKbWikiPages, type KbWikiCitation, type KbWikiPage } from '@/shared/kbWiki'
import type { KbProcessJobView, KbProcessStageView, KbProcessStatView } from '@/shared/kbProcessView'
import {
  deriveSavedKbStages,
  effectiveKbJobState,
  normalizeKbProcessingPath,
  type KbJobState,
  type KbSavedSummary,
  type KbStageKey,
  type KbStageState,
} from '@/shared/kbProcessing'

// 学习模块并入知识库：按需加载，避免首屏为学习模块买单
const LearningModule = defineAsyncComponent(() => import('@/components/KnowledgeBase/learning/LearningProvider.vue'))

// 问题库（Question Bank）数据层与纯逻辑工具
import {
  splitQuestionText,
  parseQuestionAnswerPairs,
  answerText,
  computeBlockQuestionVectors,
  choiceLabelsOf,
  normalizeQuestionAnswerFields,
  keepQuestionsForBlocks,
} from '@/shared/kbQuestions'
import type { KbQuestion, QuestionAnswerRef } from '@/shared/kbQuestions'

// 问题生成提示词（「生成选择题选项」开关打开时用 choiceQuestionPrompt 整份替换纯问答提示词）
import { choiceQuestionPrompt } from '@/services/learningPrompt'

import { getDocument } from 'pdfjs-dist'
// pdf.js 运行时资源（worker / CMap / 标准字体）：统一在 @/lib/pdfjs 配置，缺 CMap 会导致整段文字不渲染
import { PDFJS_RUNTIME_OPTIONS } from '@/lib/pdfjs'

// GraphRAG 风格工具
import {
  buildExtractionSystemPrompt,
  buildEntityDescriptionPrompt,
  buildCommunityReportPrompt,
  detectCommunitiesFromOntology,
  computeBM25Score,
  runStrategy,
  getStrategies,
  getEnabledStrategies,
  setUserStrategies,
} from '@/shared/graphrag'
import { summarizeFile, INGESTION_PRIMITIVES, PRIMITIVE_META, clearEntityVectorCache } from '@/shared/graphrag/primitives'
import type { ExtractedEntity, ExtractedRelation, CommunityReport, RetrievalContext, IngestionContext } from '@/shared/graphrag'
import type { CommunityResult } from '@/shared/graphrag/community'
import { collectCommunityContext } from '@/shared/graphrag/community'

// KB 文件级通用工具（文件类型判定/规范化/格式化/Markdown 预处理），父壳与视图子组件共享
import { isPdfFile, isWordFile, isImageFile, isMediaFile, isAudioFile, stripFrontmatter, mdPathOf, hasCorrespondingMd, isKbSidecarFile } from '@/lib/kbFile'
import {
  OCR_MAX_IMAGE_SIDE,
  llmConfigByKey,
  loadOcrModelPref,
  loadOcrSourcePref,
  ocrImage,
  prepareOcrImage,
  rankOcrModels,
} from '@/lib/knowFile/ocr'
import { transcribeAudioBlob } from '@/services/asr/manager'
import { closeVectorDbHandle, kbdbPathOf, getVectorDbInfo, buildVectorChunks, upsertVectorChunks, formatVectorBytes, hydrateBlockVectorsFromDb, deleteVectorDb, upsertFileVectorsToDb, reconcileVectorDb, replaceVectorDb, slimLegacyKb, type KbVectorDbInfo } from '@/lib/kbVectorDb'
// 检索基础：余弦相似度等（单一实现，父壳与 headless/子组件共享）
import { cosineSimilarity, ensureSideVectorsForStrategy, makeVectorDbSliceScorer } from '@/shared/kbRetrieval'
import { matchSliceKeyword } from '@/shared/kbSliceSearch'
import { kbTestSnapshot } from '@/store/kbTestSnapshot'
import {
  appendKnowledgeHistory,
  buildKbEvidenceRefs,
  buildKbEvidenceRefsFromBlocks,
  canVerifyKbItem,
  kbEvidenceHealth,
  kbTrustLabel,
  kbTrustStatus,
  knowledgeMetaOf,
  newKnowledgeMeta,
} from '@/shared/kbEvidence'
import type { KbEvidenceRef, KbEvidenceVerification, KbKnowledgeOrigin, KbKnowledgeMeta, KbReviewEvent } from '@/shared/kbEvidence'
import {
canonicalizeKbRelationType,
createDefaultKnowledgeSchema,
DEFAULT_KB_RELATION_TYPES_TEXT,
createKnowledgeSchemaFromLegacy,
formatKnowledgeSchemaForPrompt,
getKbRelationDisplayName,
isKbRelationAllowed,
  normalizeKbEntityFacts,
  normalizeKnowledgeSchema,
  normalizeKbRelationCode,
  parseKbRelationCodes,
  resolveKbEntityType,
  withKbCandidatesFromEntities,
} from '@/shared/kbSchema'
import type { KbEntityFact, KbKnowledgeSchema } from '@/shared/kbSchema'
import {
  appendKbFileHistory,
  appendKbFileRevision,
  classifyKbFileRole,
  computeKbFileHealth,
  dismissConversionChange,
  makeKbHistoryEvent,
  kbBytesHash,
  kbFileBaseName,
  kbFileExtension,
  kbFileKey,
  kbFileStem,
  kbPathInsideRoot,
  kbTextHash,
  replaceKbPathStringsDeep,
  rewriteKbMarkdownLinks,
  textDiffStats,
} from '@/shared/kbFileManager'
import type { KbFileHealthState, KbFileHistoryEvent, KbFileHistoryType, KbFileJob, KbFileRecord, KbFileRegistry, KbFileRevision, KbFileRole, KbPathMapping } from '@/shared/kbFileManager'
import {
  groupSemanticCandidates,
  mergeSemanticChunks,
  prepareSemanticCandidates,
  splitLongSemanticBlock,
  splitStructuredMarkdown,
} from '@/shared/kbSemanticSlice'
import { acquireFileWatchFor, onFileSystemChanged, releaseFileWatchFor } from '@/lib/knowFile/fileWatch'

const ontologyData = ref<{
  nodes: any[],
  edges: any[]
}>({
  nodes: [],
  edges: []
})

// 本体节点坐标缓存：更新时保留已有节点位置，避免整图重置闪烁
const ontologyNodePosCache = new Map<string, { x: number; y: number }>()

// 本体视图全部节点总数（实体 + 切片 + 文件 + 元信息，由 OntologyViewer 上报）
const ontologyTotalNodes = ref(0)

// 社区检测结果数据
const communityResult = ref<CommunityResult | null>(null)
// 社区报告列表（LLM 生成）
const communityReports = ref<CommunityReport[]>([])

// 测试用例（测试页自动生成/编辑，随 .kb 保存与加载）
// refs[i] = 第 i 条问题的「关联切片」（由问题库 answerBlocks/srcBlockId 派生）：
// 测试页据此按「切片身份」判定检索是否召回了正确切片，而非拿 LLM 推理答案文本做子串匹配。
interface TestCaseRef { srcBlockId?: string; blockIds: string[] }
// source: 'bank'=测试用例由问题库派生（自动跟随）；'external'=外部 Excel 导入的独立测试集（仅评测，不写入问题库/知识库）
const testCases = ref<{ questions: string[], answers: string[], refs?: TestCaseRef[], source?: 'bank' | 'external' }>({ questions: [], answers: [], refs: [], source: 'bank' })
const onTestCasesChange = (data: { questions: string[], answers: string[], refs?: TestCaseRef[], source?: 'bank' | 'external' }) => {
    testCases.value = {
        questions: data.questions || [],
        answers: data.answers || [],
        refs: data.refs || [],
        // 未显式变更来源时沿用当前来源（对「外部导入集」的手动编辑仍保持 external，不被自动派生误覆盖）
        source: data.source ?? testCases.value?.source ?? 'bank',
    }
}

// 测试页结果快照（结构由 testManager 定义）：仅在「处理配置 → 保存测试结果到 KB 文件」开启时写入 .kb。
// 传引用不深拷贝：保存时序列化即可，避免每轮测试都复制大数组。
interface KbTestData {
    savedAt?: string
    settings?: { searchNum?: number; repeat?: number; hitMode?: string; matchMode?: string }
    testResults?: any[]
    rankAnalysisResults?: any[]
    allStrategyStats?: any[]
    allStrategySliceResults?: any[]
    strategyRuns?: Record<string, any[]>
}
// 测试结果快照：放在模块级（@/store/kbTestSnapshot）而不是组件内 ref ——
// 面板被销毁重挂时组件内 ref 会重置，但模块级快照还在，重挂后由 testManager 自动恢复测试数据
const testData = kbTestSnapshot as any
const onTestDataChange = (data: KbTestData) => { testData.value = data || null }

let idCounters = {
    block: 0,
    entity: 0,
    relation: 0
}

// 生成简短ID
const shortId = (type: 'block' | 'entity' | 'relation'): string => {
    idCounters[type]++
    const prefix = type === 'block' ? 'b' : (type === 'entity' ? 'e' : 'r')
    return `${prefix}${idCounters[type]}`
}

// 重置ID计数器（构建本体前调用）
const resetIdCounters = () => {
    idCounters = { block: 0, entity: 0, relation: 0 }
}

const handleNodeClick = (node:any) => {
  console.log('点击节点:', node)
}

import {usestore} from '@/store'
import { useTallLayout } from '@/composables/useTallLayout'
import { getPlatform, hasCapability } from '@/platform'
import { beginLongTask, updateLongTask, endLongTask } from '@/platform/longTask'
const store=usestore()

// 细长窗口（高宽比 > 16:9，如手机竖屏）：顶栏只留标签条并让其**横向滑动**，
// 否则 8 个标签在手机上会被裁掉、点不到（与主页 / 知识管理 / 设置同一套判定，见 useTallLayout）
const isTallLayout = useTallLayout()

let files = ref([]) as any
const selectedFileIndex = ref(-1) as any
let documents = ref([{name:'全部'}]) as any
let documentName = ref("全部") as any
let blocks = ref([]) as any
/**
 * 会话内「上次停留的标签页」与「上次成功加载的知识库(.kb)路径」（模块级，跨组件重挂存活）：
 * 面板若被销毁重挂（KeepAlive 未命中 / 窗口重载），init 会优先把它重新打开并把视图切回原标签页，
 * 而不是回退到「自动知识库」——那会清空已加载的切片 / 问题库 / 文件摘要（表现为「切回来数据没了」）。
 */
let lastViewMode: string = 'qa'
let lastLoadedKbPath: string | null = null
/** 窄屏是否已经进过分区内容：首次进入显示分区列表，之后直接进上次分区 */
let sectionVisited = false
let viewMode = ref(lastViewMode || 'qa')

// ==================== 模块壳层（工具栏 + 分区导航 + 窄屏二级页面） ====================
const zh = computed(() => store.locales === 'zh')
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280)
function syncViewportWidth(): void {
    if (typeof window !== 'undefined') viewportWidth.value = window.innerWidth
}
/** 窄屏/细长：不显示左侧分区栏，改成「分区列表 → 分区内容」两级页面。
 *  阈值与主页完全一致：`isTallLayout()` 或窗口宽度 <= 640（home.vue 的 MOBILE_MAX_WIDTH）。 */
const MOBILE_MAX_WIDTH = 640
const isNarrow = computed(() => isTallLayout.value || viewportWidth.value <= MOBILE_MAX_WIDTH)
/** 窄屏一级页面（分区列表）；宽屏恒为 false，左栏常驻 */
const showSectionList = ref(false)
const showKbMenu = ref(false)
const navCollapsed = ref(false)
const learnTab = ref('overview')
const learningStatus = ref('')
const learnDueCount = ref(0)
const learnMistakeCount = ref(0)
/** 配置页当前分组：由工具栏三个按钮切换，不再有设置页内部导航 */
const configGroup = ref<'knowledgebase' | 'strategy' | 'process'>('knowledgebase')
  let prompt = ref("")
  const lastQaQuestion = ref('')
/** 问答页模式：普通问答 / 学习答疑（只依据当前知识库切片，带引用） */
const qaLearnMode = ref(false)
/** 空闲态：未提问时用知识图谱展示知识库；开始生成时切换成文字（带过渡） */
const qaAsked = ref(false)
const qaGenerating = ref(false)
const showQaGraph = computed(() => !qaAsked.value && !qaGenerating.value)
/** 问答页右侧图谱：选中的节点 + 渲染后的描述 */
const qaSelectedNodeId = ref('')
const qaSelectedNode = ref<any>(null)
/** 右侧知识库概览面板：图谱 / 原文 / 实体 / 问题 / 推理路径 */
const qaSideView = ref<'graph' | 'evidence' | 'entities' | 'questions' | 'steps'>('graph')
/** 从问答概览点击实体后，本体图谱需要聚焦的节点 id */
const ontologyFocusId = ref('')
/** 本次查询的文件摘要相似度（文件增强检索时用于文件节点排序/大小） */
const qaFileSimilarity = ref<Record<string, number>>({})
function cosine01(a: number[], b: number[]): number {
    if (!a?.length || !b?.length || a.length !== b.length) return 0
    let dot = 0, na = 0, nb = 0
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
    if (!na || !nb) return 0
    return Math.max(0, Math.min(1, dot / Math.sqrt(na * nb)))
}
const qaNodeDesc = computed(() => {
    const item: any = qaSelectedNode.value
    if (!item) return ''
    const path = String(item.path || item.filePath || '')
    const fileSummary = path ? fileIndex.value.get(path)?.content : ''
    const raw = item.description
        || item.answer
        || item.text
        || item.question
        || fileSummary
        || item.content
        || item.summary
        || item.preview
        || item.name
        || item.label
        || item.id
        || ''
    return String(raw || '').trim()
})

/** 本次答案的佐证节点：文件 + 关联实体（KbGraphPreview 高亮） */
const qaRelevantIds = computed(() => {
    const ids = new Set<string>()
    const blockIds = new Set<string>()
    for (const ev of currentEvidence.value) {
        if (ev.filePath) ids.add(`f:${String(ev.filePath).replace(/\\/g, '/')}`)
        if (ev.id != null) {
            blockIds.add(String(ev.id))
            ids.add(`slice:${ev.id}`)
        }
    }
    for (const ent of graphEntities.value as any[]) {
        const abs = Array.isArray(ent?.associatedBlocks) ? ent.associatedBlocks : []
        if (abs.some((id: any) => blockIds.has(String(id)))) ids.add(`entity:${ent.id || ent.name}`)
    }
    return [...ids]
})

/** 右侧面板的实体 / 问题列表（按佐证分数优先，其次名称） */
const qaListLimit = computed(() => Math.max(1, Number(model.value.evidenceTopK) || 10))
const qaEvidenceList = computed(() =>
    [...currentEvidence.value].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0)).slice(0, qaListLimit.value)
)
const qaEntityList = computed(() => {
    const score = (ent: any) => Number(qaNodeScores.value[`entity:${ent?.id || ent?.name}`] || 0)
    const rel = (ent: any) => qaRelevantIds.value.includes(`entity:${ent?.id || ent?.name}`) ? 1 : 0
    return [...(graphEntities.value as any[])].sort((a, b) =>
        (rel(b) - rel(a)) || (score(b) - score(a)) || String(a?.name || '').localeCompare(String(b?.name || ''))
    ).slice(0, qaListLimit.value)
})
function questionScore(q: any): number {
    const direct = Number(q?.score ?? q?.similarity ?? 0) || 0
    let overlap = 0
    const ids = [q?.srcBlockId, ...((q?.answerBlocks || []).map((r: any) => r?.blockId))]
    for (const id of ids) {
        if (id == null) continue
        overlap = Math.max(overlap, Number(qaNodeScores.value[`slice:${id}`] || 0))
    }
    return Math.max(direct, overlap)
}
const qaQuestionList = computed(() =>
    (questionBank.value as any[])
        .filter((q) => q && q.status !== 'merged' && (q.text || q.question))
        .sort((a, b) => questionScore(b) - questionScore(a))
        .slice(0, qaListLimit.value)
)
const qaNodeScores = computed<Record<string, number>>(() => {
    const out: Record<string, number> = {}
    const byBlock = new Map<string, number>()
    // 文件增强：摘要相似度是文件节点的主分数
    for (const [path, sim] of Object.entries(qaFileSimilarity.value)) {
        out[`f:${String(path).replace(/\\/g, '/')}`] = Math.max(out[`f:${String(path).replace(/\\/g, '/')}`] || 0, Number(sim) || 0)
    }
    for (const ev of currentEvidence.value) {
        const score = Number(ev.score) || 0
        if (ev.id != null) {
            const id = String(ev.id)
            byBlock.set(id, Math.max(byBlock.get(id) || 0, score))
            out[`slice:${id}`] = Math.max(out[`slice:${id}`] || 0, score)
        }
        if (ev.filePath) {
            const key = `f:${String(ev.filePath).replace(/\\/g, '/')}`
            out[key] = Math.max(out[key] || 0, score)
        }
    }
    for (const ent of graphEntities.value as any[]) {
        const abs = Array.isArray(ent?.associatedBlocks) ? ent.associatedBlocks : []
        let score = 0
        for (const id of abs) score = Math.max(score, byBlock.get(String(id)) || 0)
        if (score > 0) out[`entity:${ent.id || ent.name}`] = score
    }
    for (const q of questionBank.value as any[]) {
        const ids = [q?.srcBlockId, ...((q?.answerBlocks || []).map((r: any) => r?.blockId))]
        let score = 0
        for (const id of ids) {
            if (id == null) continue
            score = Math.max(score, byBlock.get(String(id)) || 0)
        }
        if (score > 0) out[`question:${q.id}`] = score
    }
    return out
})

/** 图谱节点点击：只在本面板内选中并在图下方显示 Markdown，不再跳转到文件/切片/实体/问题页 */
function onQaGraphSelect(payload: any): void {
    const node = payload?.node
    const item = payload?.item
    if (!node) return
    qaSelectedNode.value = item
    qaSelectedNodeId.value = node.id
    qaSideView.value = 'graph'
}
let result = ref(store.locales=="zh"
    ? `### 👋 欢迎使用知识库问答

提问前请先准备好知识库，有以下几种方式：

- **📂 打开文件夹**：点击顶部工具栏的文件夹路径，在菜单中选择「选择新文件夹…」，选择存放 Markdown 文档的文件夹
- **⚡ 自动知识库**：默认使用当前文件夹数据，提问时若尚未切片/向量化，系统将自动处理
- **💾 选择 .kb 文件**：在顶部工具栏的知识库下拉框中选择一个已保存的知识库版本

也可以先到「切片」分区手动切片/向量化，再回来提问。`
    : `### 👋 Welcome to Knowledge Base QA

Prepare a knowledge base before asking:

- **📂 Open folder**: click the folder path in the top toolbar and choose "Choose a new folder…" to pick a folder with Markdown documents
- **⚡ Auto KB**: uses the current folder's data by default; slicing/embedding runs automatically when you ask
- **💾 Pick a .kb file**: select a saved knowledge base version from the knowledge-base dropdown in the top toolbar

You can also manually slice/embed in the "Slices" section, then come back to ask.`)
let kb_state = ref("")
// 独立性评审「不合适」计数（问题页评审仅会话内标记；由 questionView 上报，用于底部状态栏常驻项）
const questionBadCount = ref(0)
// 独立性评审活动状态：进行中/完成汇总（底部状态栏常驻显示，不受 6s 自动清除影响）
const questionReviewStatus = ref('')
const questionReviewRunning = ref(false)
const questionViewRef = ref<any>(null)
const fullPipelineRunning = ref(false)

// 检索测试/批测的实时进度上报（保留事件接口；当前由测试面板自身展示）
let kbLiveState = ref("")

// 自动处理问题进度（语义去重+择优+多答案合并，由 testManager 上报）
let dedupProgress = ref<{ total: number; compared: number; dupCount: number; mergedCount: number; current: number } | null>(null)

// 检索方式选择（策略可配置，选项来自策略注册表）
let queryMethod = ref('similarity')

// 策略注册表加载与刷新（配置 UI 写入 localStorage 后在此合并）
const strategyVersion = ref(0)
const refreshStrategies = () => { strategyVersion.value++ }
const loadPersistedStrategies = () => {
    try {
        const saved = JSON.parse(localStorage.getItem('knowrag_strategies') || '[]')
        setUserStrategies(saved)
    } catch {
        setUserStrategies([])
    }
}
loadPersistedStrategies()
// QA 下拉选项来自可配置策略注册表（响应策略配置变更）
const strategyOptions = computed(() => {
    void strategyVersion.value
    return getEnabledStrategies().map(s => ({ id: s.id, label: s.label, kind: s.kind }))
})

// 按所选检索方式执行查询（统一走 runChatStrategy）
const handleSearch = async () => {
    const q = prompt.value
    if (!q || !q.trim()) {
        ElMessage.warning(store.locales == 'zh' ? '请输入问题' : 'Please enter a question')
        return
    }
    // 并发守卫：一次提问会跑「嵌入 + 全量打分 + BM25/策略」，上千切片时本身就很重；
    // 连续点发送/回车会让多份检索同时压在主线程上（内存翻倍、结果互相覆盖、慢机被杀）。
    if (qaGenerating.value) {
        ElMessage.info(store.locales == 'zh' ? '上一次提问还在检索中，请稍候…' : 'The previous question is still running')
        return
    }
    if (!getEnabledStrategies().some(s => s.id === queryMethod.value)) {
        queryMethod.value = 'similarity'
    }
    lastQaQuestion.value = q.trim()
    // 从图谱切换成文字：生成一开始就替换（带 qa-swap 过渡），而不是等首包内容
    qaAsked.value = true
    qaGenerating.value = true
    qaSelectedNode.value = null
    qaSelectedNodeId.value = ''
    qaSideView.value = 'graph'
    qaFileSimilarity.value = {}
    result.value = store.locales == 'zh' ? '正在准备知识库...' : 'Preparing knowledge base...'
    const learnRule = qaLearnMode.value
        ? (store.locales == 'zh'
            ? '你是学习答疑助手。只依据下方提供的知识库切片作答，不要使用外部知识；每个结论句末用 [n] 标注引用切片序号；资料不足时明确说明“资料不足”，不要编造。'
            : 'You are a learning tutor. Answer only from the provided knowledge-base slices; do not use outside knowledge. Add a [n] citation at the end of each claim. If the slices are insufficient, say so explicitly; never invent.')
        : ''
    const question = learnRule ? `${learnRule}\n\n${q}` : q
    try {
        await runChatStrategy(queryMethod.value, question)
    } catch (e: any) {
        // 检索/嵌入失败不能把整个知识库组件抛给 PluginBoundary（会显示「扩展出错了」）
        const msg = String(e?.message || e || '')
        result.value = store.locales == 'zh'
            ? `检索失败：${msg || '模型或嵌入服务不可用'}\n\n请检查模型来源、嵌入模型配置或网络连接后重试。`
            : `Retrieval failed: ${msg || 'model/embedding service unavailable'}\n\nCheck the model source, embedding model and network, then retry.`
        kb_state.value = store.locales == 'zh' ? '检索失败' : 'Retrieval failed'
        console.warn('[知识库] 问答检索失败:', e)
    } finally {
        qaGenerating.value = false
    }
}

/** 把当前带引用的问答回答沉淀为可编辑的 Wiki 页（不覆盖自动实体页）。 */
function saveQaAnswerAsWiki() {
    const text = String(result.value || '').trim()
    const zhText = store.locales === 'zh'
    if (qaGenerating.value || !text) {
        ElMessage.warning(zhText ? '当前没有可沉淀的问答回答' : 'No QA answer is available to save')
        return
    }
    if (/^检索失败/.test(text) || /^Retrieval failed/.test(text)) {
        ElMessage.warning(zhText ? '检索失败的回答不建议保存为 Wiki' : 'A failed retrieval answer should not be saved')
        return
    }
    const kbKey = processingStatusPath.value
    if (!kbKey) {
        ElMessage.warning(zhText ? '请先打开工作区或知识库' : 'Open a workspace or knowledge base first')
        return
    }
    const question = lastQaQuestion.value.trim() || prompt.value.trim() || (zhText ? '问答沉淀' : 'QA synthesis')
    const title = question.length > 60 ? question.slice(0, 60) + '…' : question
    const citations: KbWikiCitation[] = qaEvidenceList.value.map((ev: any) => ({
        blockId: String(ev.id ?? ''),
        file: String(ev.label || ev.filePath || '').replace(/\\/g, '/').split('/').pop() || '',
        quote: String(ev.content || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    })).filter((c: KbWikiCitation) => c.blockId)
    const citationLines = citations.length
        ? citations.map((c, i) => `${i + 1}. **[${i + 1}] ${c.file || '未命名文件'}**（切片 \`${c.blockId}\`）：${c.quote}`).join('\n')
        : '_暂无关联切片引用_'
    const body = [
        `# ${title}`,
        '',
        text,
        '',
        '## 引用切片',
        '',
        citationLines,
        '',
    ].join('\n')
    const now = Date.now()
    const page: KbWikiPage = {
        id: `qa:${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'qa',
        title,
        subtitle: zhText ? `问答沉淀 · ${citations.length} 条引用` : `From QA · ${citations.length} citation(s)`,
        body,
        citations,
        links: [],
        sourceHash: kbTextHash(body),
    }
    addCustomWikiPage(kbKey, page)
    ElMessage.success(zhText
        ? `已沉淀为 Wiki 页${citations.length ? `（${citations.length} 条切片引用）` : '（当前回答没有切片引用）'}`
        : `Saved as a Wiki page${citations.length ? ` with ${citations.length} citation(s)` : ' (no slice citations)'}`)
}

// ==================== 模块壳层：分区导航 / 工具栏 / 搜索 ====================
const navQuestionCount = computed(() =>
    questionBank.value.filter((q: any) => q.status !== 'merged' && q.text).length
)

const navGroups = computed<NavGroup[]>(() => {
    const t = (zhText: string, enText: string) => zh.value ? zhText : enText
    const missingMd = normalizeState.value.missing > 0
    const unembedded = blocks.value.length > 0 && embeddedCount.value < blocks.value.length
    return [
        {
            label: '',
            items: [
                { key: 'qa', label: t('问答', 'QA'), icon: 'fa-comment-o' },
                { key: 'process', label: t('处理', 'Processing'), icon: 'fa-tachometer', dot: processPanelQueuedCount.value > 0 || processingBusy.value },
            ],
        },
        {
            label: t('资料', 'Sources'),
            items: [
                { key: 'file', label: t('文件', 'Files'), icon: 'fa-book', count: files.value.length, dot: missingMd },
                { key: 'slice', label: t('切片', 'Slices'), icon: 'fa-file-text-o', count: blocks.value.length, dot: unembedded },
            ],
        },
        {
            label: t('知识', 'Knowledge'),
            items: [
                { key: 'wiki', label: 'Wiki', icon: 'fa-wikipedia-w' },
                { key: 'card', label: t('实体', 'Entities'), icon: 'fa-cubes', count: globalEntities.value.size },
                { key: 'ontology', label: t('图谱', 'Graph'), icon: 'fa-eercast', count: globalEntities.value.size },
                { key: 'question', label: t('题库', 'Question bank'), icon: 'fa-question-circle-o', count: navQuestionCount.value },
                { key: 'review', label: t('核对', 'Review'), icon: 'fa-check-square-o', count: pendingReviewCount.value },
            ],
        },
        {
            label: t('学习', 'Learning'),
            items: [
                { key: 'learn-overview', label: t('总览', 'Overview'), icon: 'fa-dashboard' },
                { key: 'learn-map', label: t('地图', 'Map'), icon: 'fa-map-o' },
                ...(learnDueCount.value > 0 ? [{ key: 'learn-review', label: t('复习', 'Review'), icon: 'fa-refresh', count: learnDueCount.value }] : []),
                ...(learnMistakeCount.value > 0 ? [{ key: 'learn-mistakes', label: t('错题本', 'Mistakes'), icon: 'fa-exclamation-circle', count: learnMistakeCount.value }] : []),
                { key: 'learn-exam', label: t('考试', 'Exam'), icon: 'fa-graduation-cap' },
            ],
        },
        {
            label: t('评测', 'Evaluation'),
            items: [
                { key: 'test', label: t('测试', 'Test'), icon: 'fa-flask' },
            ],
        },
    ]
})

const activeSection = computed(() => {
    if (viewMode.value === 'learn') return `learn-${learnTab.value}`
    if (viewMode.value === 'set') return ''
    const v = viewMode.value
    const keys = navGroups.value.flatMap((g) => g.items.map((i) => i.key))
    return keys.includes(v) ? v : 'qa'
})
const activeSectionLabel = computed(() => {
    const hit = navGroups.value.flatMap((g) => g.items).find((i) => i.key === activeSection.value)
    return hit?.label || (zh.value ? '问答' : 'QA')
})

const currentKbLabel = computed(() => {
    const kb: any = knowledgeBases.value[selectedKbIndex.value]
    if (kb?.label) return kb.label
    return store.root
        ? (zh.value ? '自动知识库' : 'Auto KB')
        : (zh.value ? '未选择知识库' : 'No KB')
})
const currentKbDisplayName = computed(() => String(currentKbLabel.value || '').replace(/\.kb$/i, ''))
const currentKbPath = computed(() => String(knowledgeBases.value[selectedKbIndex.value]?.path || ''))
const isAutoKb = computed(() => {
    const kb: any = knowledgeBases.value[selectedKbIndex.value]
    return !kb?.path || !!kb?.auto
})

const kbHealthKind = computed<'ok' | 'warn'>(() => {
    if (!store.root) return 'warn'
    if (files.value.length > 0 && !isSliced.value) return 'warn'
    if (missingFiles.value.length > 0) return 'warn'
    if (blocks.value.length > 0 && embeddedCount.value < blocks.value.length) return 'warn'
    return 'ok'
})
const kbHealthText = computed(() => {
    if (!store.root) return zh.value ? '未选择文件夹' : 'No folder'
    if (files.value.length > 0 && !isSliced.value) {
        return zh.value ? `${files.value.length} 个文件未切片` : `${files.value.length} files unsliced`
    }
    const missing = missingFiles.value.length
    const pending = Math.max(0, blocks.value.length - embeddedCount.value)
    if (missing && pending) return zh.value ? `${missing} 缺失 · ${pending} 待向量化` : `${missing} missing · ${pending} pending`
    if (missing) return zh.value ? `${missing} 项缺失` : `${missing} missing`
    if (pending) return zh.value ? `${pending} 项待办` : `${pending} pending`
    return zh.value ? '已就绪' : 'Ready'
})

// 问答页空闲态图谱：直接传本体实体/关系，颜色由 KbGraphPreview 按切片向量覆盖情况计算
const graphEntities = computed(() => Array.from(globalEntities.value.values()))
const graphRelations = computed(() => Array.from(globalRelations.value.values()))

function selectSection(key: string): void {
    sectionVisited = true
    showKbMenu.value = false
    if (key.startsWith('learn-')) {
        learnTab.value = key.slice('learn-'.length)
        viewMode.value = 'learn'
    } else {
        viewMode.value = key
        learningStatus.value = ''
    }
    if (isNarrow.value) showSectionList.value = false
}

/** 复习/错题本为空时隐藏导航；若正停在被隐藏页面则回到总览 */
function applyLearnCounts(counts: { due: number; mistakes: number }): void {
    learnDueCount.value = Math.max(0, Number(counts?.due) || 0)
    learnMistakeCount.value = Math.max(0, Number(counts?.mistakes) || 0)
    if (viewMode.value !== 'learn') return
    if ((learnTab.value === 'review' && !learnDueCount.value) || (learnTab.value === 'mistakes' && !learnMistakeCount.value)) {
        learnTab.value = 'overview'
    }
}

/** 工具栏三个配置按钮：直接打开配置页对应分组 */
function openConfig(group: 'knowledgebase' | 'strategy' | 'process'): void {
    configGroup.value = group
    sectionVisited = true
    viewMode.value = 'set'
    learningStatus.value = ''
    if (isNarrow.value) showSectionList.value = false
}

/** 错题本/练习/考试的“问一下”：跳到问答页并预填题目，不自动发送 */
function onLearningAsk(question: string): void {
    viewMode.value = 'qa'
    qaLearnMode.value = true
    prompt.value = String(question || '')
    learningStatus.value = ''
    nextTick(() => {
        const el = document.querySelector<HTMLTextAreaElement>('.qa-composer-input')
        el?.focus()
    })
}

function backToSectionList(): void {
    showSectionList.value = true
}

async function selectKb(index: number): Promise<void> {
    showKbMenu.value = false
    selectedKbIndex.value = index
    await loadKnowledgeBases(index)
}

function saveFromMenu(): void {
    showKbMenu.value = false
    void save()
}

/**
 * 全部重跑：转化文件 → 切片 → 向量化 → 提取问题 → 独立性评审
 * → 提取本体 → 检测社区 → 推理报告。阶段进度复用 prepState（底部状态栏）。
 */
async function runFullPipeline(): Promise<void> {
    if (fullPipelineRunning.value) return
    if (!store.root) {
        ElMessage.warning(store.locales === 'zh' ? '请先选择知识库文件夹' : 'Please select a KB folder first')
        return
    }
    fullPipelineRunning.value = true
    resetPrepState()
    prepState.active = true
    _suppressKbMsg = true
    const zh = store.locales === 'zh'
    const stages = zh
        ? ['转化文件', '切片', '向量化', '提取问题', '独立性审核', '提取本体', '检测社区', '推理报告']
        : ['Convert files', 'Slice', 'Embed', 'Extract questions', 'Independence review', 'Extract ontology', 'Detect communities', 'Reason reports']
    prepState.steps = stages.map((step, i) => ({
        step: `${i + 1}/${stages.length} ${step}`,
        status: i === 0 ? 'running' as const : 'pending' as const,
        detail: '',
    }))

    const step = (i: number, status: 'pending' | 'running' | 'done' | 'error', detail = '') => {
        setPrepStep(i, status, detail)
        if (status === 'running') kb_state.value = `${stages[i]}…`
    }
    let current = 0
    try {
        step(0, 'running', zh ? '正在把 PDF/Word 转为 Markdown…' : 'Converting PDF/Word to Markdown…')
        await normalizeFiles()
        step(0, 'done', zh ? '文件转化完成' : 'Files converted')

        current = 1
        step(1, 'running', zh ? '正在读取文件并按策略切分…' : 'Reading files and slicing…')
        await sliceOnly(true, (detail) => step(1, 'running', detail), { preserveQuestions: false })
        if (!blocks.value.length) throw new Error(zh ? '没有可切片的文档' : 'No documents to slice')
        step(1, 'done', zh ? `切片完成：${blocks.value.length} 个` : `Sliced: ${blocks.value.length}`)

        current = 2
        step(2, 'running', zh ? '正在生成切片向量…' : 'Generating embeddings…')
        await embedBlocks((detail) => step(2, 'running', detail))
        if (!isEmbedded.value) throw new Error(zh ? '向量化未完成，请检查嵌入模型' : 'Embedding did not finish; check the embed model')
        step(2, 'done', zh ? '切片向量化完成' : 'Slice embeddings done')

        current = 3
        step(3, 'running', zh ? '正在提取问题…' : 'Extracting questions…')
        await startExtract()
        step(3, 'done', zh ? `问题提取完成：${questionBank.value.length} 条` : `Questions: ${questionBank.value.length}`)

        current = 4
        step(4, 'running', zh ? '正在做独立性审核…' : 'Reviewing independence…')
        await nextTick()
        if (questionViewRef.value?.runReview) await questionViewRef.value.runReview()
        step(4, 'done', zh ? '独立性审核完成' : 'Independence review done')

        current = 5
        step(5, 'running', zh ? '正在提取本体…' : 'Extracting ontology…')
        await startBuildOntology((detail) => step(5, 'running', detail))
        step(5, 'done', zh ? `本体完成：${globalEntities.value.size} 个实体` : `Ontology: ${globalEntities.value.size} entities`)

        current = 6
        step(6, 'running', zh ? '正在检测社区…' : 'Detecting communities…')
        detectCommunities()
        step(6, 'done', zh ? `社区检测完成：${communityResult.value?.count ?? 0} 个` : `Communities: ${communityResult.value?.count ?? 0}`)

        current = 7
        step(7, 'running', zh ? '正在推理社区报告…' : 'Reasoning community reports…')
        await generateCommunityReportsAction((detail) => step(7, 'running', detail))
        step(7, 'done', zh ? '社区报告完成' : 'Community reports done')

        await refreshBuildManifest()
        fileChanges.value = { added: [], modified: [], deleted: [] }
        scanNormalizeStatus()
        scanSummaryStatus()
        kb_state.value = zh ? '全部重跑完成' : 'All stages rerun'
        ElMessage.success(zh ? '全部重跑完成：知识库已可问答、学习与评测' : 'All stages rerun: ready for Q&A, learning and tests')
    } catch (e: any) {
        const msg = String(e?.message || e || '')
        step(current, 'error', msg || (zh ? '处理失败' : 'Failed'))
        kb_state.value = zh ? `全部重跑中断：${msg || '处理失败'}` : `Rerun stopped: ${msg || 'failed'}`
        console.warn('[知识库] 全部重跑失败:', e)
    } finally {
        fullPipelineRunning.value = false
        prepState.active = false
        _suppressKbMsg = false
    }
}

// 只显示文件夹名称（悬停时显示完整路径）
const rootFolderName = computed(() => {
    if (!store.root) return store.locales == 'zh' ? '未选择文件夹' : 'No folder'
    const parts = store.root.split(/[\\/]/).filter(Boolean)
    return parts[parts.length - 1] || store.root
})

// ==================== 测试结果侧车文件 + 知识库说明 ====================
/** 测试结果文件后缀：与 .kb 同目录的 <库名>.testdata.json */
const TESTDATA_SUFFIX = '.testdata.json'
function testDataSidecarName(kbFileName: string): string {
    return String(kbFileName || '').replace(/\.kb$/i, '') + TESTDATA_SUFFIX
}
function testDataSidecarPathOf(kbPath: string): string {
    return String(kbPath || '').replace(/\.kb$/i, '') + TESTDATA_SUFFIX
}
/** 同名目录（<dir>/<name>.kb → <dir>），用于拼接侧车文件路径 */
function dirOfPath(path: string): string {
    const normalized = String(path || '').replace(/\\/g, '/')
    const at = normalized.lastIndexOf('/')
    return at > 0 ? normalized.slice(0, at) : ''
}
/** 知识库说明：从 .kb 载入、保存时写回；版本管理页可直接编辑 */
const kbDescription = ref('')

/**
 * 旧 .kb（内联 testData）→ 侧车文件迁移（3.1）。
 *
 * 顺序很重要：先写 `<库名>.testdata.json`，成功后才把 .kb 重写成
 * `testData: null + config.testDataFile`；任一步失败都保持原文件不动
 * （数据仍在 .kb 里，下次保存还会再尝试分离），不会把测试结果弄丢。
 */
async function migrateInlineTestData(kbPath: string, data: any): Promise<void> {
    try {
        const fileName = String(kbPath).replace(/\\/g, '/').split('/').pop() || ''
        const sidecarName = testDataSidecarName(fileName)
        const sidecarPath = testDataSidecarPathOf(kbPath)
        const payload = {
            version: 1,
            savedAt: new Date().toISOString(),
            kb: fileName,
            data: data.testData ?? null,
        }
        const sideOk = await getPlatform().fs.saveText(sidecarPath, JSON.stringify(payload))
        if (!sideOk) return
        const next = {
            ...data,
            description: String(data.description || kbDescription.value || ''),
            testData: null,
            config: { ...(data.config || {}), version: '3.1', testDataFile: sidecarName },
        }
        const kbOk = await getPlatform().fs.saveText(kbPath, JSON.stringify(next))
        if (!kbOk) return
        model.value.saveTestResults = true
        console.info('[knowRAG] 测试结果已分离到侧车文件:', sidecarPath)
        kb_state.value = store.locales === 'zh'
            ? `测试结果已分离到 ${sidecarName}，.kb 体积已减小`
            : `Test results moved to ${sidecarName}; .kb is smaller now`
    } catch (e) {
        console.warn('[knowRAG] 测试结果迁移失败（原 .kb 保持不变）:', e)
    }
}

// 当前问答的佐证（证据）列表
let currentEvidence = ref<Array<{
    id: string
    label: string
    filePath: string
    content: string
    score: number
    method: string
    reason?: string
}>>([])

// Agentic 推理步骤（工具调用轨迹，问答右侧「推理路径」tab 展示）
let agentSteps = ref<Array<{
    round: number
    tool: string
    args: any
    result: string
    status: 'running' | 'done' | 'error'
    /** 步骤来源：prefetch=系统预取 / tool=模型调用 / fallback=模型未调工具时系统补检索 / model=模型回合决策 */
    kind?: 'prefetch' | 'tool' | 'fallback' | 'model'
    note?: string
}>>([])

// 问答右侧面板 tab（推理路径 / 佐证，两栏切换）
const rightTab = ref<'steps' | 'evidence'>('steps')
// 有效 tab：所选 tab 无内容时自动回退到有内容的 tab
const activeRightTab = computed(() => {
    const hasSteps = agentSteps.value.length > 0
    const hasEvidence = currentEvidence.value.length > 0
    if (rightTab.value === 'steps' && hasSteps) return 'steps'
    if (rightTab.value === 'evidence' && hasEvidence) return 'evidence'
    if (hasSteps) return 'steps'
    if (hasEvidence) return 'evidence'
    return 'steps'
})

// Agentic 工具中文标签（推理路径面板展示）
const qaAgentToolLabel = (tool: string): string => {
    const map: Record<string, string> = {
        'kb_search': store.locales == 'zh' ? '事实检索' : 'kb_search',
        'file_search': store.locales == 'zh' ? '文件搜索' : 'file_search',
        'entity_link': store.locales == 'zh' ? '实体定位' : 'entity_link',
        'entity_slice': store.locales == 'zh' ? '实体切片' : 'entity_slice',
        'graph_hop': store.locales == 'zh' ? '图谱多跳' : 'graph_hop',
        'community_search': store.locales == 'zh' ? '社区搜索' : 'community_search',
    }
    return map[tool] || tool
}

// 推理路径步骤来源标签：系统预取 / 模型决策 / 模型工具 / 系统补检索
const qaAgentStepKind = (st: any): string => {
    const kind = st?.kind || 'tool'
    if (kind === 'prefetch') return store.locales == 'zh' ? '系统预取' : 'pre-fetch'
    if (kind === 'model') return store.locales == 'zh' ? '模型决策' : 'model'
    if (kind === 'fallback') return store.locales == 'zh' ? '系统补检索' : 'fallback'
    return store.locales == 'zh' ? '模型工具' : 'tool'
}

// 佐证筛选（topK）：按来源（method）分组、组内按分数降序（0 分保持原序），
// 跨组轮转取前 topK（每组各出 1 条轮流选，避免单一来源垄断），最后按原顺序返回
const filterEvidenceTopK = (evidence: any[], topK: number): any[] => {
    const K = Math.max(1, topK || 10)
    if (!evidence || evidence.length <= K) return evidence || []
    const groups = new Map<string, any[]>()
    for (const e of evidence) {
        const key = e.method || 'other'
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key)!.push(e)
    }
    for (const arr of groups.values()) arr.sort((a, b) => (b.score || 0) - (a.score || 0))
    const keys = [...groups.keys()]
    const idx: Record<string, number> = {}
    keys.forEach(k => idx[k] = 0)
    const chosen: any[] = []
    let anyLeft = true
    while (chosen.length < K && anyLeft) {
        anyLeft = false
        for (const k of keys) {
            if (chosen.length >= K) break
            const arr = groups.get(k)!
            if (idx[k] < arr.length) { chosen.push(arr[idx[k]++]); anyLeft = true }
        }
    }
    const chosenSet = new Set(chosen)
    return evidence.filter(e => chosenSet.has(e))
}

// Agentic 佐证筛选（topK）：所有证据已按原始问题重排（score=语义相关度），
// 全局按分数降序取前 K（0 分垫底、同分保持原顺序），不再跨来源轮转，
// 使 Agentic 的 topK 严格对齐问题相关度
const pickTopKByScore = (evidence: any[], topK: number): any[] => {
    const K = Math.max(1, topK || 10)
    if (!evidence || evidence.length <= K) return evidence || []
    const ranked = evidence
        .map((e, i) => ({ e, i, s: e.score || 0 }))
        .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    const chosen = new Set(ranked.slice(0, K).map(x => x.e))
    return evidence.filter(e => chosen.has(e))
}

// 佐证分数的相对展示基准：取当前显示证据的最大分（避免高分饱和/伪分值导致全部显示 100%），
// 展示为「该条证据相关度 / 当前最相关证据」的相对百分比
const evidenceMaxScore = computed(() => {
    let m = 0
    for (const e of currentEvidence.value) m = Math.max(m, e.score || 0)
    return m || 0
})

// 佐证方法标签
const getEvidenceMethodLabel = (method: string): string => {
    const labels: Record<string, string> = {
        'similarity': store.locales == 'zh' ? '相似度' : 'Similarity',
        'community': store.locales == 'zh' ? '社区' : 'Community',
        'multiHop': store.locales == 'zh' ? '多跳' : 'Multi-hop',
        'ontology': store.locales == 'zh' ? '本体' : 'Ontology',
        'agentic': store.locales == 'zh' ? '智能检索' : 'Agentic',
        'file': store.locales == 'zh' ? '文件' : 'File',
        'entity': store.locales == 'zh' ? '实体' : 'Entity',
        'dense': store.locales == 'zh' ? '稠密' : 'Dense',
        'graph': store.locales == 'zh' ? '图谱' : 'Graph',
    }
    return labels[method] || method
}

// 监听 kb_state 变化：仅「错误」保留 ElMessage 弹窗，其余状态由处理面板/文件面板展示
let _kbMsgInstance: any = null
// 自动处理（自动准备知识库/自动构建本体社区）期间抑制错误弹窗
let _suppressKbMsg = false

// 状态文本分类：错误 / 成功 / 警告 / 普通信息
const classifyKbMsg = (val: string): 'success' | 'warning' | 'info' | 'error' => {
  if (/失败|错误|error|fail|出错|Error/.test(val)) return 'error'
  if (/完成|成功|complete|success|已生成|判定/.test(val)) return 'success'
  if (/没有|未找到|警告|warning|暂停|停止|已暂停/.test(val)) return 'warning'
  return 'info'
}

watch(kb_state, (val) => {
  if (_suppressKbMsg) return
  if (!val || classifyKbMsg(val) !== 'error') return
  if (_kbMsgInstance) {
    _kbMsgInstance.close()
    _kbMsgInstance = null
  }
  _kbMsgInstance = ElMessage({
    message: val,
    type: 'error',
    duration: 3000,
    grouping: true
  })
})

let knowledgeBases = ref([]) as any
let selectedKbIndex = ref(0) as any
// 是否已从 .kb 文件读取知识库（false 表示处于自动知识库模式）
const isKbLoaded = ref(false)

// 从 localStorage 恢复上次选择的嵌入模型（作为无 .kb、且设置页未配置默认嵌入模型时的兜底）
const savedEmbedModel = localStorage.getItem('knowrag_embed_model') || 'nomic-embed-text:latest'

// 当前全局 AI 来源（统一跟随 store.AIconfig.llm.type，不再单独选择来源）
const curLlmType = (store.AIconfig?.llm?.type as KbProvider) || 'ollama'
const curLlmCfg = kbAi.getProviderConfig(store.AIconfig?.llm, curLlmType) || {}

// 嵌入模型是否被「知识库显式锁定」：true = 处理配置中用户自选 或 .kb 自带；false = 跟随设置页默认嵌入模型
const embedPinned = ref(false)
/** 旧版自由文本实体类型提示词的默认值；旧 .kb 没有 knowledgeSchema 时据此迁移。 */
const LEGACY_ENTITY_TYPES_SEED = '概念、对象、事物、主体、人物、组织、地点、事件、时间、角色、系统、过程、方法、工具、材料、属性、状态、规则、策略'

let model = ref({
    // 兼容旧字段（仅 Ollama 旧版地址，已不使用；连接配置取自 store.AIconfig.llm[type]）
    url:"http://127.0.0.1:11434",
    list:[] as any,
    think:false,
    // 默认嵌入模型：优先设置页(AI 来源)配置的默认嵌入模型；无 .kb 且未显式指定时跟随它
    embed: curLlmCfg.embed_model || savedEmbedModel,
    // 评测用嵌入模型（测试标签页选择）：留空=跟随上面的 embed（设置中的嵌入模型）。
    // 只覆盖本知识库在评测/检索时实际使用的嵌入模型，不修改设置里的嵌入模型；随 .kb 落盘（config.testEmbedModel）
    testEmbed: '',
    process: curLlmCfg.model || store.AIconfig.llm.ollama.model,
    processPrompt:store.locales=="zh"?"请阅读下面的资料，针对资料内容列出若干“问题”，并为每个问题给出一个能直接回答它的“答案”。严格遵循以下格式，每个问题与答案独占一行成对出现：\n问题：<问题文本>\n答案：<答案文本>\n问题与答案都要分开存储，不要拼接成一句话；不要编号、不要标题、不要分组、不要任何解释或前后缀。若资料无法回答某个设问，则只保留“问题：”行、省略“答案：”。资料如下：":"Read the following information. For each question it can answer, output the question and a concise answer, one pair per two lines as: \nQuestion: <question>\nAnswer: <answer>\nKeep the question and answer as separate lines/fields; do NOT merge them into one sentence. No numbering, headings, grouping labels, explanations, or any prefix/suffix. If the text cannot answer a question you posed, output only its \"Question:\" line without \"Answer:\". The information is as follows:",
    searchMethod:"CS",
    searchMode:"按数量",
    matchRatio:0.58,
    searchNum:10,
    evidenceTopK:10,
    searchCharacter:2500,
    chat: curLlmCfg.model || store.AIconfig.llm.ollama.model,
    sliceStrategy:"语义",
    // Agentic 最终重排：融合工具通道分（子查询/原始问题检索分）与原始问题内容余弦的权重
    // （默认等权 0.5；0=只用原始问题内容余弦，1=只用工具通道分）
    agentSubQueryWeight: 0.5,
    // Agentic 检索工具内部候选池大小（默认 15）：工具召回的证据全部并入证据池参与最终重排，
    // 抬高召回上限；模型读到的上下文仍只取「切片数量」条，不增加提示词体积
    agentToolTopN: 15,
    sliceMaxChars: 4000,
    sliceOverlapChars: 300,
    semanticSplitThreshold: 0.86,
    maxTestCases: 50,
    questionDedupEnabled: true,
    questionDedupThreshold: 0.85,
    questionMergeEnabled: true,
    /**
     * 推理问题时一并生成**选择题选项**（每组 4 个 A–D + 正确答案标签）。
     * 打开后问题生成改用选择题提示词，问题库记录 choiceMap + answerChoices（正确标签），
     * extraAnswer 仍是**文字答案**（正确选项正文）；学习模块据此走确定性判分。
     */
    questionChoiceOptions: true,
    // 基础通道权重：问题增强 0.7 + 切片 0.3。
    // 0.7 来自参数网格实测（612 题，IN/LOO 两种协议）：sw=0.7 时 IN 95.1% / LOO 84.0%，
    // 在「查询接近题库已有问题」与「查询换说法」两种场景下都稳健。
    // 旧默认 0.0 会关闭问题增强通道，使所有策略退化为纯切片余弦检索。
    summaryWeight: 0.7,
    sliceWeight: 0.3,
    // 默认不把向量内联进 .kb：保存时自动写入同目录 .kbdb；无法写库时仍会回退为内联向量，避免丢失。
    saveVectors: false,
    // 3.2：保存时自动写入 <库名>.kbdb（默认开）；关掉后不再自动建库，已有库仍增量同步
    autoVectorDb: true,
    // 向量库精度：float32 / int8（约 1/4 体积）；改变后需「重建向量库」重写
    vectorQuant: 'float32' as 'float32' | 'int8',
    // 是否把「测试页结果」写入 .kb 文件（默认 false=不写）：测试用例本来就会保存，这里额外保存
    // 检索结果/位次分析/策略召回对比/检索过程，重新加载即可复现对比数据（不重跑），代价是 KB 变大
    saveTestResults: false,
    // BM25 相关配置（默认开启：实测在「查询换说法」场景下带来 +20pp）
    // bm25Weight=0.3 由四格网格搜索确定：四格均值 84.2% 最高；
    // 增大到 0.5 虽在 LOO 上更好（84.0%），但会让 IN 从 98.5% 掉到 95.1%、
    // 合成集 IN 从 97.7% 掉到 80.4%，整体不划算。
    bm25Enabled: true,
    bm25Weight: 0.3,
    bm25K1: 1.5,
    bm25B: 0.75,
    cosineWeight: 0.7,
    // 本体构建配置
    ontologyBatchSize: 8,
    // 提取问题时是否「边推理边向量化」。默认 false：先全部推理，结束后统一补一次向量。
    // 原因：LM Studio 等单服务下对话模型与嵌入模型不能同时常驻，边推理边嵌入会每条都换载模型，硬件不足时极慢。
    extractEmbedQuestions: false,
    // 实体链接（本体增强/多跳）是否允许 LLM 兜底匹配。默认 true（质量优先）；
    // 关闭后本体增强全程只用嵌入模型，避免每轮查询都因对话兜底调用而反复换载模型（批量评测提速明显）。
    entityLinkLlm: true,
    // 旧版实体类型提示词（兼容读取）与升级后的可管理类型 Schema
    ontologyEntityTypes: LEGACY_ENTITY_TYPES_SEED,
    knowledgeSchema: createDefaultKnowledgeSchema(),
    // 卡片描述推理提示词模板（默认自带模板，留空则使用代码内置默认），占位符: {{entityName}} {{entityTypes}} {{content}} {{language}}
    entityDescriptionPrompt: '你是一个知识图谱专家。请根据提供的文本内容，为实体"{{entityName}}"生成一个准确、完整的描述。\n\n实体类型参考：{{entityTypes}}\n\n要求：\n1. 描述应完全基于提供的文本，不要添加外部知识\n2. 概括该实体的核心特征、定义、职能或作用\n3. 如果文本中有多个方面的信息，应综合概括\n4. 描述应简洁明了，控制在200字以内\n5. 不要用引号包裹整个描述\n6. 只返回描述文本，不要有任何其他内容\n\n文本内容：\n{{content}}',
    // 本体推理描述词 - 关系类型
    ontologyRelationTypes: DEFAULT_KB_RELATION_TYPES_TEXT,
})

// ==================== 统一模型来源客户端（多 provider 支持） ====================
// 知识库模块统一使用全局 AI 配置（store.AIconfig.llm.type），连接配置（URL / API Key / 模型）
// 取自 store.AIconfig.llm[type]；嵌入模型优先用已加载 .kb 的配置，否则用该来源的默认嵌入模型。
/** 实际生效的嵌入模型：测试标签页的选择优先（留空则跟随「设置中的嵌入模型」） */
const effectiveEmbedModel = (): string => String(model.value.testEmbed || model.value.embed || '')

const buildKbSpec = (): KbModelSpec => {
    const type: KbProvider = (store.AIconfig?.llm?.type as KbProvider) || 'ollama'
    const cfg = kbAi.getProviderConfig(store.AIconfig?.llm, type) || {}
    return {
        llmType: type,
        config: cfg,
        embed: effectiveEmbedModel() || cfg.embed_model || '',
        chat: model.value.chat || cfg.model || '',
        process: model.value.process || cfg.model || '',
        think: model.value.think,
        temperature: store.AIconfig?.llm?.temperature ?? 0.7,
        maxTokens: store.AIconfig?.llm?.max_tokens ?? 8192,
        topP: store.AIconfig?.llm?.top_p ?? 1,
        // 当前来源无嵌入模型时，嵌入回退到「嵌入兜底」设置的来源（默认 Ollama；聊天/处理仍用当前来源）
        embedFallback: kbAi.buildEmbedFallbackFromStore(store),
    }
}

// 全局 AI 来源切换 → 重新拉取该来源模型列表并同步模型选择（不再单独维护来源）
watch(() => store.AIconfig?.llm?.type, async () => {
    const cfg = kbAi.getProviderConfig(store.AIconfig?.llm, (store.AIconfig?.llm?.type as KbProvider) || 'ollama') || {}
    model.value.list = []
    if (!model.value.chat) model.value.chat = cfg.model || ''
    if (!model.value.process) model.value.process = cfg.model || ''
    try { await getModel() } catch (e) { console.error('同步模型来源拉取失败:', e) }
})

// 全局 AI 配置中「当前来源」模型调整（设置页修改后）→ 及时同步本模块对话/处理模型，
// 避免只使用打开模块时配置的模型（buildKbSpec / testManager 均优先读取 model.value.chat/process）
watch(
    () => {
        const llm = store.AIconfig?.llm || {}
        const type: KbProvider = (llm.type as KbProvider) || 'ollama'
        return kbAi.getProviderConfig(llm, type)?.model || ''
    },
    (m) => {
        if (!m) return
        if (model.value.chat !== m) model.value.chat = m
        if (model.value.process !== m) model.value.process = m
    }
)

// 「设置页默认嵌入模型」变化（设置 → AI 来源 → 默认嵌入模型）→ 本知识库未被显式锁定、且尚未向量化时自动跟随，
// 使「知识库默认嵌入模型 = 设置页默认嵌入模型」成立；已被 .kb / 处理配置锁定或已向量化则不改动（避免维度不一致）。
watch(
    () => {
        const llm = store.AIconfig?.llm || {}
        const type: KbProvider = (llm.type as KbProvider) || 'ollama'
        return kbAi.getProviderConfig(llm, type)?.embed_model || ''
    },
    (def, old) => {
        if (!def || def === old || embedPinned.value) return
        if (blocks.value.some((b: any) => b.A_vector && b.A_vector.length)) return
        if (questionBank.value.some((q: any) => q.qVector && q.qVector.length)) return
        if (model.value.embed === def) return
        model.value.embed = def
    }
)

// 便捷封装：嵌入 / 对话 / 流式对话 / Agentic
const kbEmbed = async (input: string | string[]): Promise<number[][]> => kbAi.embed(buildKbSpec(), input)
const kbChat = async (messages: any[], opts?: any): Promise<string> => kbAi.chat(buildKbSpec(), messages, opts)
const wikiGenerateText = async (system: string, user: string): Promise<string> =>
    kbChat([{ role: 'system', content: system }, { role: 'user', content: user }], { temperature: 0.2 })
const kbStreamChat = async (messages: any[], onChunk: (c: string) => void, opts?: any): Promise<string> =>
    kbAi.streamChat(buildKbSpec(), messages, onChunk, opts)

// ==================== 切片卡片显示（Ctrl + 滚轮缩放） ====================
// 基准尺寸（100%），按住 Ctrl + 滚轮整体缩放，缩放值持久化
const SLICE_BASE = {
    minColWidth: 180,       // 网格最小列宽(px)，越大卡片越宽、每行数量越少
    cardHeight: 150,        // 卡片高度(px)
    labelSize: 10,          // 卡片标题字号(px)
    contentSize: 8,         // 内容字号(px)
    contentMaxHeight: 120,  // 内容最大高度(px)
}
const savedSliceZoom = parseFloat(localStorage.getItem('knowrag_slice_zoom') || '1')
const sliceZoom = ref(isFinite(savedSliceZoom) ? Math.min(2, Math.max(0.6, savedSliceZoom)) : 1)
const sliceViewCfg = computed(() => {
    const z = sliceZoom.value
    return {
        minColWidth: Math.round(SLICE_BASE.minColWidth * z),
        cardHeight: Math.round(SLICE_BASE.cardHeight * z),
        labelSize: +(SLICE_BASE.labelSize * z).toFixed(1),
        contentSize: +(SLICE_BASE.contentSize * z).toFixed(1),
        contentMaxHeight: Math.round(SLICE_BASE.contentMaxHeight * z),
    }
})
watch(sliceZoom, (v) => {
    localStorage.setItem('knowrag_slice_zoom', String(v))
})
// Ctrl + 滚轮缩放；返回 false 阻止浏览器默认页面缩放
const handleSliceWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return
    e.preventDefault()
    const step = e.deltaY > 0 ? -0.1 : 0.1
    sliceZoom.value = Math.min(2, Math.max(0.6, +(sliceZoom.value + step).toFixed(2)))
    // 卡片变大后若可视区出现空白且仍有更多切片，自动补足填满
    nextTick(() => fillViewportIfShort())
    return false
}
const resetSliceZoom = () => {
    sliceZoom.value = 1
}

// 切片策略切换提示（底部状态栏移除后改为轻量消息）
const showPrepHint = (msg: string) => {
    if (msg) ElMessage.info({ message: msg, duration: 4000, grouping: true })
}

// 切片策略实施说明（切换策略时用底部状态栏提示，不再弹窗）
function getSliceStrategyDesc(strategy: string): string {
    const maxChars = model.value.sliceMaxChars
    const overlapChars = model.value.sliceOverlapChars
    const threshold = model.value.semanticSplitThreshold
    if (strategy === '标识符') {
        return `按文档中的多个连续空行切分为段落；段落超过 ${maxChars} 字符时按句子二次切分，并为相邻切片补充 ${overlapChars} 字符重叠（仅用于向量化）。`
    }
    if (strategy === '智能') {
        return `按一级标题（章节/第X条/一、/1./【】等）切分；未识别到标题时自动回退到标识符策略，同样应用大小上限与重叠。`
    }
    if (strategy === '结构') {
        return `按 Markdown 标题、公式与表格/代码原子块打包到单切片上限（${maxChars} 字符），公式不单独成片；不调用嵌入模型，段落标题会跟随后续内容。`
    }
    if (strategy === '语义') {
        return `先按结构块准备内容（标题向后绑定、公式跟随说明文字），再向量化并按相邻余弦相似度（阈值 ${threshold}）切主题边界；过短片段会合并到相邻内容，避免公式和短段落碎片化。`
    }
    return ''
}

watch(() => model.value.sliceStrategy, (val) => {
    const desc = getSliceStrategyDesc(val)
    if (desc) {
        showPrepHint(store.locales === 'zh' ? `切片策略「${val}」：${desc}` : `Slice strategy "${val}": ${desc}`)
    }
})

// ==================== 手动添加实体相关状态 ====================
const showAddEntityModal = ref(false)
const newEntityName = ref('')
const isAddingEntity = ref(false)
const addEntityError = ref('')

// 新增：实时匹配统计
const matchStats = ref({
    matchedBlocksCount: 0,
    isDuplicate: false,
    duplicateName: '',
    matchedFilePaths: [] as string[]
})

// 新增：实时搜索匹配切片
const searchMatchingBlocks = () => {
    const name = newEntityName.value.trim()
    
    if (!name) {
        matchStats.value = {
            matchedBlocksCount: 0,
            isDuplicate: false,
            duplicateName: '',
            matchedFilePaths: []
        }
        addEntityError.value = ''
        return
    }
    
    if (name.length > 100) {
        matchStats.value = {
            matchedBlocksCount: 0,
            isDuplicate: false,
            duplicateName: '',
            matchedFilePaths: []
        }
        addEntityError.value = store.locales === 'zh' ? '实体名称不能超过100个字符' : 'Entity name cannot exceed 100 characters'
        return
    }
    
    // 检查是否重复
    const key = name.toLowerCase()
    const isDuplicate = globalEntities.value.has(key)
    const duplicateName = isDuplicate ? globalEntities.value.get(key)?.name || '' : ''
    
    if (blocks.value.length === 0) {
        matchStats.value = {
            matchedBlocksCount: 0,
            isDuplicate,
            duplicateName,
            matchedFilePaths: []
        }
        addEntityError.value = store.locales === 'zh' ? '没有切片数据，请先处理文件' : 'No slice data, please process files first'
        return
    }
    
    // 搜索匹配的切片
    const matchedBlockIds: string[] = []
    const matchedFilePaths: string[] = []
    
    for (const block of blocks.value) {
        let isMatched = false
        
        // 在切片内容中搜索
        if (block.A && block.A.includes(name)) {
            isMatched = true
        }
        
        // 在问题中搜索
        if (!isMatched && block.Q && block.Q !== '问题未推理' && block.Q.includes(name)) {
            isMatched = true
        }
        
        if (isMatched) {
            if (!matchedBlockIds.includes(block.id)) {
                matchedBlockIds.push(block.id)
            }
            if (!matchedFilePaths.includes(block.filePath)) {
                matchedFilePaths.push(block.filePath)
            }
        }
    }
    
    matchStats.value = {
        matchedBlocksCount: matchedBlockIds.length,
        isDuplicate,
        duplicateName,
        matchedFilePaths
    }
    
    // 清除之前的错误（如果没有问题的话）
    if (matchedBlockIds.length === 0) {
        addEntityError.value = store.locales === 'zh' ? 
            `未找到包含"${name}"的切片` : 
            `No blocks containing "${name}" found`
    } else if (isDuplicate) {
        addEntityError.value = store.locales === 'zh' ? 
            `实体"${name}"已存在，添加将更新关联切片` : 
            `Entity "${name}" already exists, adding will update associations`
    } else {
        addEntityError.value = ''
    }
}

// 监听实体名称变化，实时更新匹配统计
watch(newEntityName, () => {
    searchMatchingBlocks()
})

// 打开模态框时重置并清空统计
const openAddEntityModal = () => {
    newEntityName.value = ''
    addEntityError.value = ''
    matchStats.value = {
        matchedBlocksCount: 0,
        isDuplicate: false,
        duplicateName: '',
        matchedFilePaths: []
    }
    showAddEntityModal.value = true
    // 下一帧聚焦输入框
    nextTick(() => {
        const input = document.getElementById('newEntityNameInput')
        if (input) input.focus()
    })
}

// 关闭模态框
const closeAddEntityModal = () => {
    if (isAddingEntity.value) return // 正在添加中不允许关闭
    showAddEntityModal.value = false
    newEntityName.value = ''
    addEntityError.value = ''
}

// 手动添加实体
const addEntityManually = async () => {
    const name = newEntityName.value.trim()
    
    // 验证
    if (!name) {
        addEntityError.value = store.locales === 'zh' ? '请输入实体名称' : 'Please enter entity name'
        return
    }
    
    if (name.length > 100) {
        addEntityError.value = store.locales === 'zh' ? '实体名称不能超过100个字符' : 'Entity name cannot exceed 100 characters'
        return
    }
    
    // 检查是否已存在
    const key = name.toLowerCase()
    if (globalEntities.value.has(key)) {
        addEntityError.value = store.locales === 'zh' ? 
            `实体"${name}"已存在` : 
            `Entity "${name}" already exists`
        return
    }
    
    if (blocks.value.length === 0) {
        addEntityError.value = store.locales === 'zh' ? 
            '没有切片数据，请先处理文件' : 
            'No slice data, please process files first'
        return
    }
    
    isAddingEntity.value = true
    addEntityError.value = ''
    kb_state.value = store.locales === 'zh' ? 
        `正在添加实体"${name}"...` : 
        `Adding entity "${name}"...`
    
    try {
        // 查找所有匹配的切片
        const matchedBlocks: any[] = []
        const matchedBlockIds: string[] = []
        const matchedFilePaths: string[] = []
        
        for (const block of blocks.value) {
            let isMatched = false
            
            // 在切片内容中搜索
            if (block.A && block.A.includes(name)) {
                isMatched = true
            }
            
            // 在问题中搜索
            if (!isMatched && block.Q && block.Q !== '问题未推理' && block.Q.includes(name)) {
                isMatched = true
            }
            
            if (isMatched) {
                matchedBlocks.push(block)
                if (!matchedBlockIds.includes(block.id)) {
                    matchedBlockIds.push(block.id)
                }
                if (!matchedFilePaths.includes(block.filePath)) {
                    matchedFilePaths.push(block.filePath)
                }
            }
        }
        
        if (matchedBlocks.length === 0) {
            addEntityError.value = store.locales === 'zh' ? 
                `未找到包含"${name}"的切片，请检查实体名称` : 
                `No blocks containing "${name}" found, please check entity name`
            isAddingEntity.value = false
            return
        }
        
        // 创建新实体
        const newEntity: OntologyEntity = {
            id: shortId('entity'),
            name: name,
            type: 'entity',
            nodeType: 'entity',
            layer: 'data',
            description: '',
            associatedBlocks: matchedBlockIds,
            associatedFiles: matchedFilePaths,
            ...newKnowledgeMeta('human', {
                descriptionAuthor: 'llm',
                history: [{ at: Date.now(), actor: 'user', action: 'created-manually', note: `按名称匹配到 ${matchedBlockIds.length} 个切片` }],
            }),
        }
        
        // 添加到全局实体
        globalEntities.value.set(key, newEntity)
        
        // 更新索引
        if (!entityToBlocksIndex.value.has(key)) {
            entityToBlocksIndex.value.set(key, new Set())
        }
        for (const blockId of matchedBlockIds) {
            entityToBlocksIndex.value.get(key)!.add(blockId)
        }
        
        // 更新视图
        updateOntologyViewer()
        updateEntityCards()
        
        kb_state.value = store.locales === 'zh' ? 
            `实体"${name}"已添加，关联${matchedBlockIds.length}个切片，正在生成描述...` : 
            `Entity "${name}" added, associated with ${matchedBlockIds.length} blocks, generating description...`
        
        // 生成描述
        await reasonEntityDescription(newEntity)
        
        // 刷新卡片视图
        updateEntityCards()
        handleCardSearch()
        
        // 更新本体视图
        updateOntologyViewer()
        
        kb_state.value = store.locales === 'zh' ? 
            `实体"${name}"添加完成！关联${matchedBlockIds.length}个切片` : 
            `Entity "${name}" added successfully! Associated with ${matchedBlockIds.length} blocks`
        
        // 关闭模态框
        showAddEntityModal.value = false
        newEntityName.value = ''
        
    } catch (error) {
        console.error('添加实体失败:', error)
        addEntityError.value = store.locales === 'zh' ? 
            `添加失败: ${error}` : 
            `Failed to add: ${error}`
        kb_state.value = store.locales === 'zh' ? 
            `添加实体"${name}"失败` : 
            `Failed to add entity "${name}"`
    } finally {
        isAddingEntity.value = false
    }
}

// 编辑实体描述
const isEditingDescription = ref(false)
const descriptionEditOriginal = ref('')
const toggleDescriptionEditing = (on: boolean) => {
    const selected = selectedEntityForCards.value
    if (on) {
        descriptionEditOriginal.value = selected?.description || ''
        isEditingDescription.value = true
    } else {
        // 卡片直接 v-model 到实体对象；退出编辑但未保存时恢复原值，避免“取消”实际改了内容。
        if (selected && descriptionEditOriginal.value !== selected.description) selected.description = descriptionEditOriginal.value
        isEditingDescription.value = false
    }
}
const saveDescriptionToGlobal = (editedText?: string) => {
    if (!selectedEntityForCards.value) return
    const key = selectedEntityForCards.value.name.toLowerCase()
    const existing = globalEntities.value.get(key)
    if (existing) {
        const previousDescription = isEditingDescription.value ? descriptionEditOriginal.value : (existing.description || '')
        const nextDescription = typeof editedText === 'string' ? editedText : String(selectedEntityForCards.value.description || '')
        Object.assign(existing, knowledgeMetaOf(existing))
        if (previousDescription !== nextDescription) {
            const previousVerification = existing.verification
            const hadEvidence = (existing.evidence || []).length
            existing.description = nextDescription
            existing.descriptionAuthor = 'human'
            existing.origin = 'human'
            existing.verification = 'unverified'
            // 旧证据只支撑旧描述；人工改写后清空，避免把不匹配的来源继续算在人工内容头上。
            existing.evidence = []
            existing.updatedAt = Date.now()
            delete existing.reviewedAt
            delete existing.reviewNote
            appendKnowledgeHistory(existing, {
                actor: 'user', action: 'description-edited', from: previousVerification, to: 'unverified',
                note: hadEvidence ? `人工编辑描述；清除 ${hadEvidence} 条旧描述证据，需重新补查` : '人工编辑描述',
            })
            isEditingDescription.value = false
            selectedEntityForCards.value = existing
            descriptionEditOriginal.value = nextDescription
            kb_state.value = store.locales === 'zh' ? '描述已保存为人工编辑，旧核对状态已重置' : 'Description saved as human-edited; prior verification was reset'
        }
        existing.description = selectedEntityForCards.value.description
        globalEntities.value.set(key, existing)
        updateEntityCards()
        updateOntologyViewer()
    }
}
// 文件摘要信息存储
let fileSummaries = ref(new Map()) as any

// 文件级摘要索引（方案B：独立于切片的文件粒度数据，summarize_file/file_score 原语消费）
let fileIndex = ref(new Map()) as any
// 摘要索引版本号（summarize_file 写入 fileIndex 后自增，触发依赖它的 computed 刷新当前选中文件摘要）
let fileIndexVersion = ref(0)
// 构建清单：filePath → { size, mtime, contentHash }，用于打开 KB 时增量变更检测
let buildManifest = ref({}) as any
// 增量更新运行标记
const incrementalRunning = ref(false)

// 保证 summaryWeight 和 sliceWeight 和为 1
watch(() => model.value.summaryWeight, (val) => {
    const v = Number(val) || 0
    model.value.sliceWeight = Math.max(0, Math.min(1, 1 - v))
})

// 保证 cosineWeight 和 bm25Weight 和为 1
watch(() => model.value.bm25Weight, (val) => {
    const v = Number(val) || 0
    model.value.cosineWeight = Math.max(0, Math.min(1, 1 - v))
})

const sliceSearchKeyword = ref('')

const filteredBlocks = computed(() => {
    // 关键字搜索：跨全库切片检索（命中 label/正文/问题/文件路径），此时忽略当前文档选择。
    // 匹配走 @/shared/kbSliceSearch（按切片缓存小写文本）：输入时不再对整段正文重复 toLowerCase，
    // 大库下逐字过滤明显更快（切片页搜索卡顿的主要来源之一）
    const kw = sliceSearchKeyword.value.trim().toLowerCase()
    if (kw) {
        return blocks.value.filter((block: any) => matchSliceKeyword(block, kw))
    }
    if (documentName.value === '全部') {
        return blocks.value;
    } else {
        return blocks.value.filter((block: any) => block.label === documentName.value);
    }
});

// ========== 滚动加载（无限滚动）相关状态 ==========
const LOAD_CHUNK_SIZE = 40
const displayedCount = ref(LOAD_CHUNK_SIZE)
const isLoadingMore = ref(false)
const hasMoreBlocks = computed(() => {
    return displayedCount.value < filteredBlocks.value.length
})

const displayedBlocks = computed(() => {
    return filteredBlocks.value.slice(0, displayedCount.value)
})

function appendMoreBlocks() {
    if (!hasMoreBlocks.value) return
    displayedCount.value = Math.min(
        displayedCount.value + LOAD_CHUNK_SIZE,
        filteredBlocks.value.length
    )
}

function loadMoreBlocks() {
    if (isLoadingMore.value || !hasMoreBlocks.value) return
    
    isLoadingMore.value = true
    
    requestAnimationFrame(() => {
        setTimeout(() => {
            appendMoreBlocks()
            isLoadingMore.value = false
            // 追加后若仍未填满可视区且还有更多，继续补足（窗口拉大 / 初始高度不足场景）
            fillViewportIfShort()
        }, 50)
    })
}

/** 当容器内容高度不足以填满可视区且仍有更多切片时，自动继续加载（窗口缩放 / 切回切片视图调用） */
async function fillViewportIfShort() {
    const container = document.querySelector('.blocks')
    if (!container || !hasMoreBlocks.value) return
    let guard = 0
    while (hasMoreBlocks.value && container.scrollHeight <= container.clientHeight + 4 && guard < 60) {
        appendMoreBlocks()
        guard++
        // 等待 DOM 渲染后再判断容器高度（displayedCount 为响应式，需下一帧生效）
        await nextTick()
    }
}

const onWindowResize = () => {
    if (viewMode.value === 'slice') {
        fillViewportIfShort()
    }
}

function handleScroll(event: Event) {
    const container = event.target as HTMLElement
    if (!container) return
    
    const scrollBottom = container.scrollHeight - container.scrollTop - container.clientHeight
    
    if (scrollBottom < 200 && hasMoreBlocks.value && !isLoadingMore.value) {
        loadMoreBlocks()
    }
}

function resetScrollLoad() {
    displayedCount.value = LOAD_CHUNK_SIZE
    isLoadingMore.value = false
}

watch(() => documentName.value, () => {
    resetScrollLoad()
})

watch(() => blocks.value.length, () => {
    resetScrollLoad()
})

// 切片视图搜索词变化 → 重置分页；切片视图可见时补足可视区（命中很少也能看到结果）
watch(() => sliceSearchKeyword.value, () => {
    resetScrollLoad()
    if (viewMode.value === 'slice') {
        nextTick(() => fillViewportIfShort())
    }
})

// 切回切片视图时，若可视区放大而切片不足，自动补足（等 DOM 渲染后再判断高度）
watch(() => viewMode.value, (v) => {
    // 记住停留的标签页：组件重挂后 init 会恢复到这里（例如切回来仍是「测试」）
    if (v) lastViewMode = v
    if (v === 'slice') {
        nextTick(() => fillViewportIfShort())
    }
    // 进入「文件」标签页时刷新摘要提示状态（直接打开文件夹/未切片时也能显示判断栏）
    if (v === 'file') {
        scanSummaryStatus()
        // 检测磁盘文件相对知识库基准的变更，刷新文件行徽标（新增/修改/删除）
        scheduleFileViewChangeCheck()
    }
})

// ==================== 问题库（Question Bank，一等实体） ====================
// 方案 A：问题只存问题库（每条独立文本 + qVector + 关联切片引用 answerBlocks/srcBlockId）；
// 切片不再持有 Q / Q_vector / Q_vectors。检索的问题增强（Q 通道）由
// computeBlockQuestionVectors 建立「切片 → 关联问题向量」索引，在 buildRetrievalContext 注入，
// UI 问答与 headless(kb_search) 的 dense_score 共用同一索引。
const questionBank = ref<KbQuestion[]>([])

// 问题 id 自增（推理/手动新增时分配；加载 .kb 后推进到现有最大值）
let qSeq = 0
const nextQuestionId = () => { qSeq++; return `q${qSeq}` }

/** 把单条问题加入问题库（prepend=true 插入最前，供手动添加便于立刻看到；默认追加末尾） */
const pushQuestion = (q: Partial<KbQuestion> & { text: string }, prepend = false): KbQuestion => {
  const full: KbQuestion = {
    id: q.id || nextQuestionId(),
    text: q.text,
    qVector: q.qVector,
    srcBlockId: q.srcBlockId,
    srcFilePath: q.srcFilePath,
    srcLabel: q.srcLabel,
    answerBlocks: q.answerBlocks || [],
    origin: q.origin || 'manual',
    status: q.status || 'kept',
    createdAt: q.createdAt || Date.now(),
    note: q.note,
    // 答案与问题分开存储（手动/导入/推理生成），必须透传否则入库即丢失
    extraAnswer: q.extraAnswer,
    // 选择题选项也必须透传（同一类错误：字段复制式构造，漏了就静默丢）
    choiceMap: q.choiceMap,
    // 正确选项标签单独存（extraAnswer 保持文字答案）
    answerChoices: q.answerChoices,
  }
  if (prepend) questionBank.value.unshift(full)
  else questionBank.value.push(full)
  return full
}

/** 批量替换某切片推理产生的问题（重推理时调用；问题只入问题库，不写切片；answers 与 texts 对齐，存入 extraAnswer） */
const replaceBlockReasonedQuestions = (
  block: any,
  texts: string[],
  vecs: (number[] | undefined)[],
  answers?: (string | undefined)[],
  /** 选择题选项（下标与 texts 对齐）；「生成选择题选项」关闭时为 undefined */
  choiceMaps?: (Record<string, string> | undefined)[],
) => {
  const blockId = block?.id
  if (!blockId) return
  // 仅移除该块「推理产生」的问题（含已合并进别的答案的），保留手动/导入等其他来源
  questionBank.value = questionBank.value.filter(q => !(q.srcBlockId === blockId && q.origin === 'reasoned'))
  const createdAt = Date.now()
  const filePath = block.filePath, label = block.label
  texts.forEach((text, k) => {
    const t = (text || '').trim()
    if (!t) return
    const ans = answers?.[k]
    const cm = choiceMaps?.[k]
    // 选择题：把正确选项标签单独存起来；extraAnswer 始终写文字答案（选项正文），
    // 这样问题库/本体/检索看到的是答案本身，而不是一个孤零零的“B”。
    const labels = cm && ans ? choiceLabelsOf(ans, cm) : []
    const textAnswer = labels.length && cm
      ? labels.map(l => cm[l]).filter(Boolean).join('；')
      : ans
    pushQuestion({
      text: t,
      qVector: vecs?.[k] || undefined,
      srcBlockId: blockId,
      srcFilePath: filePath,
      srcLabel: label,
      answerBlocks: [{ blockId, filePath, label }],
      // LLM 顺带生成的答案与问题分开存储（见 KbQuestion.extraAnswer）
      extraAnswer: textAnswer || undefined,
      // 选择题选项 + 正确标签：学习模块用答案标签判分，知识库展示答案文字
      choiceMap: cm && Object.keys(cm).length ? cm : undefined,
      answerChoices: labels.length ? labels : undefined,
      origin: 'reasoned',
      status: 'kept',
      createdAt,
    })
  })
}

// ---------- 供「问题」标签页（questionView）调用的操作原语 ----------

/** 整体替换问题库（去重应用 / 导入 / 审核结果落地等） */
const applyQuestionBank = (list: KbQuestion[]) => {
  questionBank.value = (list || []).map(q => normalizeQuestionAnswerFields(q))
  for (const q of questionBank.value) {
    const m = /(\d+)$/.exec(q.id || '')
    if (m) qSeq = Math.max(qSeq, Number(m[1]))
  }
}

/** 手动添加问题（自动补向量；可选外部参考答案与参考切片） */
const addManualQuestion = async (text: string, extraAnswer?: string, answerBlocks?: QuestionAnswerRef[]) => {
  const t = (text || '').trim()
  if (!t) return null as KbQuestion | null
  // 手动问题也可指定参考切片（答案来源）：首个切片补为主来源切片，参与问题增强索引关联
  const first = (answerBlocks || [])[0]
  const q = pushQuestion({
    text: t,
    extraAnswer,
    origin: 'manual',
    status: 'kept',
    answerBlocks: answerBlocks || [],
    srcBlockId: first?.blockId || undefined,
    srcFilePath: first?.filePath || undefined,
    srcLabel: first?.label || undefined,
  }, true)
  try {
    const e = await kbEmbed(t)
    if (e?.[0]) q.qVector = e[0]
  } catch (e) { console.warn('问题向量化失败', e) }
  return q
}

/** 按 id 删除问题 */
const removeQuestionById = (id: string) => {
  const i = questionBank.value.findIndex(q => q.id === id)
  if (i >= 0) questionBank.value.splice(i, 1)
}

/** 清空问题库全部问题：危险操作，二次确认；切片 / 文件不受影响，测试页由问题库派生的用例一并清空 */
const clearAllQuestions = async () => {
  const zh = store.locales === 'zh'
  const count = questionBank.value.length
  if (count === 0) {
    kb_state.value = zh ? '问题库已经是空的' : 'The question bank is already empty'
    return
  }
  // 提取仍在进行时清空会被后续批次继续写入（恢复断点还会再次补回）→ 先停下再清
  if (extractProgress.value.isRunning || extractProgress.value.isPaused) {
    kb_state.value = zh
      ? '问题提取正在运行/暂停中，请先「停止提取」再清空问题库'
      : 'Question extraction is running/paused — stop it before clearing the bank'
    return
  }
  try {
    await ElMessageBox.confirm(
      zh
        ? `确定要清空问题库中的全部 ${count} 个问题吗？\n\n切片与文件内容不受影响；「测试」页中由问题库派生的用例会一并清空（外部导入的独立用例保留）。此操作无法撤销。`
        : `Clear all ${count} questions from the question bank?\n\nSlices and files are unaffected; test cases derived from the question bank are cleared too (imported standalone cases are kept). This cannot be undone.`,
      zh ? '清空全部问题' : 'Clear All Questions',
      {
        type: 'warning',
        confirmButtonText: zh ? '清空' : 'Clear',
        cancelButtonText: zh ? '取消' : 'Cancel',
        closeOnClickModal: false,
      },
    )
  } catch { return }

  questionBank.value = []
  // 测试用例为问题库派生产物：来源为问题库时同步清空（外部导入的独立测试集不动）
  if (testCases.value.source !== 'external') {
    testCases.value = { questions: [], answers: [], refs: [], source: 'bank' }
  }
  kb_state.value = zh ? `已清空问题库（${count} 个问题）` : `Question bank cleared (${count} questions)`
}

/** 更新问题（文本变化时重新向量化） */
const updateQuestionById = async (id: string, patch: Partial<KbQuestion>) => {
  const q = questionBank.value.find(x => x.id === id)
  if (!q) return
  if (patch.text !== undefined && patch.text !== q.text) {
    q.text = patch.text
    try {
      const e = await kbEmbed(q.text)
      q.qVector = e?.[0] || undefined
    } catch (e) { console.warn('问题重新向量化失败', e) }
  }
  Object.assign(q, patch)
}

/** 补全缺失的问题向量。分批批量嵌入（同一嵌入模型只加载一次，避免逐条调用与反复换载模型）。
 *  gate：每批前的闸门（返回 false 立即结束），供「提取结束后统一补齐」阶段响应暂停 / 停止 */
const embedMissingQuestionVectors = async (onMsg?: (msg: string) => void, gate?: () => Promise<boolean>) => {
  const todo = questionBank.value.filter(q => q.status !== 'merged' && q.text && !(q.qVector && q.qVector.length))
  const BATCH = 16
  let done = 0
  let embedded = 0
  let lastError = ''
  for (let start = 0; start < todo.length; start += BATCH) {
    if (gate && !(await gate())) break
    const batch = todo.slice(start, start + BATCH)
    try {
      const embs = await kbEmbed(batch.map(q => q.text))
      batch.forEach((q, k) => { const v = embs?.[k]; if (v) { q.qVector = v; embedded++ } })
    } catch (e: any) {
      // 以前静默吞掉：所有批次失败时仍把 done 当成成功数、状态栏继续显示“已向量化”
      lastError = String(e?.message || e || '')
      console.warn('[knowRAG] 问题向量化失败:', e)
      break
    }
    done += batch.length
    onMsg?.(`向量化问题 ${done}/${todo.length}`)
  }
  if (lastError) {
    onMsg?.(store.locales === 'zh'
      ? `问题向量化失败：${lastError}（已成功 ${embedded}/${todo.length} 条）`
      : `Question embedding failed: ${lastError} (${embedded}/${todo.length} done)`)
  }
  return embedded
}

/** 设置页「处理配置」修改嵌入模型：确认后用新模型清空并重新向量化切片与问题（维度不一致会破坏检索，故默认重算） */
const handleEmbedModelChange = async (next: string) => {
    const raw = (next || '').trim()
    // “跟随默认”或留空：解析为当前实际生效的嵌入模型（设置页默认 → Ollama 默认 → nomic）并固化为具体值，
    // 避免在向量生成后默认值再变化导致维度不一致（存储/写入 .kb 的一律是具体模型名）。
    let target = raw
    if (!target) {
        const cfg = kbAi.getProviderConfig(store.AIconfig?.llm, (store.AIconfig?.llm?.type as KbProvider) || 'ollama') || {}
        const ollamaCfg = kbAi.getProviderConfig(store.AIconfig?.llm, 'ollama') || {}
        target = cfg.embed_model || ollamaCfg.embed_model || 'nomic-embed-text:latest'
    }
    const prevM = String(model.value.embed || '')
    if (target === prevM) return
    const zh = store.locales === 'zh'
    const sliceCount = blocks.value.length
    const questionCount = questionBank.value.filter((q: any) => q.status !== 'merged').length
    const hasOldVectors = blocks.value.some((b: any) => b.A_vector && b.A_vector.length)
        || questionBank.value.some((q: any) => q.qVector && q.qVector.length)
    // 已有旧向量 → 需先确认（将清空并重算）；尚无向量 → 直接切换即可
    if (hasOldVectors) {
        try {
            await ElMessageBox.confirm(
                zh
                    ? `将嵌入模型由「${prevM}」切换为「${target}」。\n\n现有切片/问题向量由旧模型生成，切换后需清空并用新模型重新向量化（切片 ${sliceCount} / 问题 ${questionCount}）。是否继续？`
                    : `Switch embedding model from "${prevM}" to "${target}".\n\nExisting slice/question vectors were built with the old model and must be cleared & re-embedded with the new one (${sliceCount} slices / ${questionCount} questions). Continue?`,
                zh ? '切换嵌入模型' : 'Change Embedding Model',
                { confirmButtonText: zh ? '切换并重新向量化' : 'Switch & re-embed', cancelButtonText: zh ? '取消' : 'Cancel', type: 'warning' }
            )
        } catch { return }
    }
    embedPinned.value = true
    model.value.embed = target
    // 设置里的嵌入模型优先于评测覆盖：清掉测试标签页的选择，避免覆盖导致本次切换不生效
    model.value.testEmbed = ''
    if (!hasOldVectors) {
        kb_state.value = zh ? `嵌入模型已设为「${target}」` : `Embedding model set to "${target}"`
        return
    }
    // 1) 清空旧切片向量
    let clearedSlice = 0
    for (const b of blocks.value) {
        if (b.A_vector && b.A_vector.length) { b.A_vector = []; clearedSlice++ }
    }
    // 2) 清空旧问题向量
    let clearedQuestion = 0
    for (const q of questionBank.value) {
        if (q.status !== 'merged' && q.qVector && q.qVector.length) { q.qVector = undefined; clearedQuestion++ }
    }
    // 3) 用新模型重新向量化切片
    if (clearedSlice > 0) {
        kb_state.value = zh ? `用「${target}」重新向量化切片...` : `Re-embedding ${clearedSlice} slices with "${target}"...`
        await embedBlocks()
    }
    // 4) 用新模型重新向量化问题
    if (clearedQuestion > 0) {
        kb_state.value = zh ? `用「${target}」重新向量化问题...` : `Re-embedding ${clearedQuestion} questions with "${target}"...`
        await embedMissingQuestionVectors()
    }
    kb_state.value = zh
        ? `嵌入模型已切换为「${target}」并完成重新向量化`
        : `Switched to "${target}" and re-embedded`
    scheduleRefreshAtlas(0)
}

/**
 * 测试标签页切换「评测用嵌入模型」（返回是否已切换；false=用户取消）：
 * - 不改动设置里的嵌入模型（model.embed），只覆盖本知识库评测/检索时实际生效的模型
 * - 新旧模型不同且已有向量时需清空重算（跨模型向量不可比：维度不同会静默得 0 分）
 * - 选择随 .kb 保存（config.testEmbedModel），下次加载自动恢复
 */
const handleTestEmbedModelChange = async (next: string): Promise<boolean> => {
    const zh = store.locales === 'zh'
    const prevOverride = String(model.value.testEmbed || '')
    const prevEffective = effectiveEmbedModel()
    model.value.testEmbed = String(next || '').trim()
    const nextEffective = effectiveEmbedModel()
    if (nextEffective === prevEffective) return true

    const sliceCount = blocks.value.filter((b: any) => b.A_vector && b.A_vector.length).length
    const questionCount = questionBank.value.filter((q: any) => q.qVector && q.qVector.length).length
    if (sliceCount > 0 || questionCount > 0) {
        try {
            await ElMessageBox.confirm(
                zh
                    ? `将评测/检索用的嵌入模型由「${prevEffective}」切换为「${nextEffective}」。\n\n现有切片/问题向量由旧模型生成，切换后需清空并用新模型重新向量化（切片 ${sliceCount} / 问题 ${questionCount}）。是否继续？`
                    : `Switch the evaluation/retrieval embedding model from "${prevEffective}" to "${nextEffective}".\n\nExisting slice/question vectors were built with the old model and must be cleared & re-embedded (${sliceCount} slices / ${questionCount} questions). Continue?`,
                zh ? '评测嵌入模型' : 'Evaluation Embedding Model',
                {
                    type: 'warning',
                    confirmButtonText: zh ? '继续' : 'Continue',
                    cancelButtonText: zh ? '取消' : 'Cancel',
                    closeOnClickModal: false,
                }
            )
        } catch {
            model.value.testEmbed = prevOverride // 取消：还原原选择
            return false
        }
    }

    // 清空旧模型的向量（评测/问答时会用新模型按需重新向量化）
    let clearedSlice = 0
    for (const b of blocks.value) {
        if (b.A_vector && b.A_vector.length) { b.A_vector = []; clearedSlice++ }
    }
    let clearedQuestion = 0
    for (const q of questionBank.value) {
        if (q.qVector && q.qVector.length) { q.qVector = undefined; clearedQuestion++ }
    }
    fileIndex.value.forEach((v: any) => { if (v && v.vector) v.vector = null })
    clearEntityVectorCache() // 实体向量缓存按模型无关的 key 存储，清掉避免陈旧向量混用
    kb_state.value = zh
        ? `评测嵌入模型已切换为「${nextEffective}」${clearedSlice || clearedQuestion ? `（已清空旧向量：切片 ${clearedSlice} / 问题 ${clearedQuestion}）` : ''}；设置中的嵌入模型未改动，向量将在评测或问答时按需重新生成`
        : `Evaluation embed model switched to "${nextEffective}"${clearedSlice || clearedQuestion ? ` (old vectors cleared: ${clearedSlice} slices / ${clearedQuestion} questions)` : ''}; the settings embed model is unchanged, vectors are re-derived on demand`
    scheduleRefreshAtlas(0)
    return true
}

/** 问题参考答案文本（外部答案优先，否则聚合答案切片内容） */
const resolveQuestionAnswerText = (q: KbQuestion): string => answerText(q, blocks.value, ' | ')

/**
 * 问题增强索引（供 buildRetrievalContext 注入 dense_score 的问题增强通道）。
 * 模板直接绑这个 computed；旧实现每个渲染/chunk 都重建 6000+ 项 Map。
 * 依赖「问题 id/状态/来源切片/向量长度」这些浅字段，向量写回时只重建一次。
 */
const questionVectorsByBlockCache = computed(() => {
    const sig = (questionBank.value || [])
        .map((q: any) => `${q?.id || ''}:${q?.status || ''}:${q?.srcBlockId || ''}:${q?.qVector?.length || 0}`)
        .join('|')
    void sig
    return computeBlockQuestionVectors(toRaw(questionBank.value) as any)
})

/** 未向量化的问题数（测试页预热项「问题向量缓存」的状态显示与是否已就绪判断） */
const questionVectorMissingCount = computed(() =>
    questionBank.value.filter((q: any) => q.status !== 'merged' && q.text && !(q.qVector && q.qVector.length)).length)

/** 问题库 → 测试用例派生（testCases 为派生产物：测试页实时反映问题库 kept 问题） */
const syncTestCasesFromBank = (notify = false) => {
  const kept = questionBank.value.filter(q => q.status !== 'merged' && q.text && q.text.trim())
  const MAX = Number(model.value.maxTestCases) || 50
  const use = kept.slice(0, MAX)
  const qs = use.map(q => q.text)
  const as = use.map(q => resolveQuestionAnswerText(q))
  // 关联切片（命中判定基准）：主来源切片 + answerBlocks 各切片 id；测试页按切片身份判定召回
  const refs: TestCaseRef[] = use.map(q => ({
    srcBlockId: q.srcBlockId,
    blockIds: (q.answerBlocks || []).map(r => r.blockId).filter((x): x is string => !!x),
  }))
  const same = JSON.stringify(testCases.value.questions) === JSON.stringify(qs)
    && JSON.stringify(testCases.value.answers) === JSON.stringify(as)
    && JSON.stringify(testCases.value.refs || []) === JSON.stringify(refs)
  if (!same) testCases.value = { questions: qs, answers: as, refs, source: 'bank' }
  if (notify) {
    kb_state.value = store.locales === 'zh'
      ? `测试用例已刷新：${qs.length} 条（上限 ${MAX}${kept.length > MAX ? `，问题库共 ${kept.length} 条` : ''}）`
      : `Test cases refreshed: ${qs.length} (max ${MAX}${kept.length > MAX ? `, ${kept.length} in bank` : ''})`
  }
}
let _deriveTimer: ReturnType<typeof setTimeout> | null = null
const deriveTestCasesFromBank = () => {
  if (_deriveTimer) clearTimeout(_deriveTimer)
  _deriveTimer = setTimeout(() => {
    // 外部导入的独立测试集不跟随问题库自动更新（用户显式点「读取测试用例」才会切回问题库派生）
    if (testCases.value.source === 'external') return
    const bankVectored = questionBank.value.some(q => q.qVector && q.qVector.length)
    const bankTouched = questionBank.value.some(q => q.origin === 'manual' || q.origin === 'imported' || q.origin === 'complex' || !!q.extraAnswer)
    if (testCases.value.questions.length > 0 && !bankVectored && !bankTouched) return
    syncTestCasesFromBank(false)
  }, 350)
}
// 只监听「会影响测试用例派生」的浅字段（问题增删 / 文本 / 答案 / 来源切片数量）。
// 旧实现用 deep watch：每批嵌入写回 qVector（6329 条 × 1024 维）都会触发一次深遍历，
// 单次约 1–2 秒，补向量期间足以把主线程拖死。
const questionBankDeriveKey = () => (questionBank.value || [])
  .map((q: any) => `${q?.id || ''}:${String(q?.text || '').length}:${String(q?.extraAnswer || '').length}:${q?.status || ''}:${Array.isArray(q?.answerBlocks) ? q.answerBlocks.length : 0}`)
  .join('|')
watch(questionBankDeriveKey, deriveTestCasesFromBank, { flush: 'post' })
/** 手动刷新（测试页「读取测试用例」按钮）：切回问题库来源，忽略自动派生守卫，按当前上限重新从问题库派生测试用例 */
const refreshTestCasesFromBank = () => {
  if (_deriveTimer) { clearTimeout(_deriveTimer); _deriveTimer = null }
  testCases.value.source = 'bank'
  syncTestCasesFromBank(true)
}

// ==================== 问题提取状态管理 ====================
interface ExtractProgress {
    isRunning: boolean
    isPaused: boolean
    currentIndex: number
    totalCount: number
    startTime: number | null
}

const extractProgress = ref<ExtractProgress>({
    isRunning: false,
    isPaused: false,
    currentIndex: 0,
    totalCount: 0,
    startTime: null
})

const saveExtractProgress = () => {
    const progressToSave = {
        currentIndex: extractProgress.value.currentIndex,
        totalCount: extractProgress.value.totalCount,
        startTime: extractProgress.value.startTime
    }
    localStorage.setItem('extractProgress', JSON.stringify(progressToSave))
}

const loadExtractProgress = () => {
    const saved = localStorage.getItem('extractProgress')
    if (saved) {
        try {
            const progress = JSON.parse(saved)
            if (progress.startTime && Date.now() - progress.startTime < 3600000) {
                extractProgress.value.currentIndex = progress.currentIndex
                extractProgress.value.totalCount = progress.totalCount
                extractProgress.value.isPaused = true
                return true
            }
        } catch (e) {}
    }
    return false
}

const clearExtractProgress = () => {
    localStorage.removeItem('extractProgress')
    extractProgress.value = {
        isRunning: false,
        isPaused: false,
        currentIndex: 0,
        totalCount: 0,
        startTime: null
    }
}

const extractProgressPercent = computed(() => {
    if (extractProgress.value.totalCount === 0) return 0
    return Math.round((extractProgress.value.currentIndex / extractProgress.value.totalCount) * 100)
})

const extractProgressText = computed(() => {
    return `提取问题: ${extractProgress.value.currentIndex}/${extractProgress.value.totalCount} (${extractProgressPercent.value}%)`
})

const pauseExtract = () => {
    if (extractProgress.value.isRunning && !extractProgress.value.isPaused) {
        extractProgress.value.isPaused = true
        saveExtractProgress()
        kb_state.value = store.locales === 'zh' ? '问题提取已暂停，点击"继续"按钮恢复' : 'Extraction paused, click "Resume" to continue'
    }
}

// ==================== 本体构建独立状态管理 ====================
interface BuildProgress {
    isRunning: boolean
    isPaused: boolean
    currentBatchIndex: number
    totalBatches: number
    currentFileIndex: number
    totalFiles: number
    currentBatchInFile: number
    totalBatchesInFile: number
    startTime: number | null
    savedOntologyState: {
        entities: any[]
        relations: any[]
        entityToBlocksIndex: any[]
    } | null
}

const buildProgress = ref<BuildProgress>({
    isRunning: false,
    isPaused: false,
    currentBatchIndex: 0,
    totalBatches: 0,
    currentFileIndex: 0,
    totalFiles: 0,
    currentBatchInFile: 0,
    totalBatchesInFile: 0,
    startTime: null,
    savedOntologyState: null
})

// 本体构建在底部状态栏（prep-status-panel）中的步骤索引（null = 未显示）；手动/按钮触发构建时用于展示进度，自动构建 ensureOntology 自行管理步骤
let ontologyStepIdx: number | null = null

const saveBuildProgress = () => {
    const ontologyState = {
        entities: Array.from(globalEntities.value.entries()).map(([key, entity]) => ({
            key: key,
            id: entity.id,
            name: entity.name,
            type: entity.type,
            ...((entity as any).typeCandidate ? { typeCandidate: (entity as any).typeCandidate } : {}),
            ...((entity as any).typeResolution ? { typeResolution: (entity as any).typeResolution } : {}),
            ...(Array.isArray(entity.facts) && entity.facts.length ? { facts: entity.facts } : {}),
            nodeType: entity.nodeType,
            layer: entity.layer,
            description: entity.description,
            associatedBlocks: entity.associatedBlocks,
            associatedFiles: entity.associatedFiles,
            ...knowledgeMetaOf(entity),
        })),
        relations: Array.from(globalRelations.value.entries()).map(([key, relation]) => ({
            key: key,
            id: relation.id,
            source: relation.source,
            target: relation.target,
            type: relation.type,
            layer: relation.layer,
            description: relation.description,
            sourceBlocks: relation.sourceBlocks,
            strength: relation.strength,
            ...knowledgeMetaOf(relation),
        })),
        entityToBlocksIndex: Array.from(entityToBlocksIndex.value.entries()).map(([entityName, blockIds]) => ({
            entityName: entityName,
            blockIds: Array.from(blockIds)
        }))
    }
    
    const progressToSave = {
        currentBatchIndex: buildProgress.value.currentBatchIndex,
        totalBatches: buildProgress.value.totalBatches,
        currentFileIndex: buildProgress.value.currentFileIndex,
        totalFiles: buildProgress.value.totalFiles,
        currentBatchInFile: buildProgress.value.currentBatchInFile,
        totalBatchesInFile: buildProgress.value.totalBatchesInFile,
        startTime: buildProgress.value.startTime,
        savedOntologyState: ontologyState
    }
    localStorage.setItem('buildProgressV3', JSON.stringify(progressToSave))
}

const loadBuildProgress = () => {
    const saved = localStorage.getItem('buildProgressV3')
    if (saved) {
        try {
            const progress = JSON.parse(saved)
            if (progress.startTime && Date.now() - progress.startTime < 3600000) {
                buildProgress.value.currentBatchIndex = progress.currentBatchIndex
                buildProgress.value.totalBatches = progress.totalBatches
                buildProgress.value.currentFileIndex = progress.currentFileIndex
                buildProgress.value.totalFiles = progress.totalFiles
                buildProgress.value.currentBatchInFile = progress.currentBatchInFile
                buildProgress.value.totalBatchesInFile = progress.totalBatchesInFile
                buildProgress.value.isPaused = true
                buildProgress.value.savedOntologyState = progress.savedOntologyState
                return true
            }
        } catch (e) {}
    }
    return false
}

const clearBuildProgress = () => {
    localStorage.removeItem('buildProgressV3')
    buildProgress.value = {
        isRunning: false,
        isPaused: false,
        currentBatchIndex: 0,
        totalBatches: 0,
        currentFileIndex: 0,
        totalFiles: 0,
        currentBatchInFile: 0,
        totalBatchesInFile: 0,
        startTime: null,
        savedOntologyState: null
    }
}

const buildProgressPercent = computed(() => {
    if (buildProgress.value.totalBatches === 0) return 0
    return Math.round((buildProgress.value.currentBatchIndex / buildProgress.value.totalBatches) * 100)
})

const buildProgressText = computed(() => {
    return `构建本体: ${buildProgress.value.currentBatchIndex}/${buildProgress.value.totalBatches} (${buildProgressPercent.value}%)`
})

const pauseBuildOntology = () => {
    if (buildProgress.value.isRunning && !buildProgress.value.isPaused) {
        buildProgress.value.isPaused = true
        saveBuildProgress()
        kb_state.value = store.locales === 'zh' ? '本体构建已暂停，点击"继续"按钮恢复' : 'Ontology building paused, click "Resume" to continue'
        if (ontologyStepIdx != null) setPrepStep(ontologyStepIdx, 'pending', store.locales === 'zh' ? '已暂停' : 'Paused')
    }
}

const stopBuildOntology = () => {
    buildProgress.value.isRunning = false
    buildProgress.value.isPaused = false
    clearBuildProgress()
    kb_state.value = store.locales === 'zh' ? '本体构建已停止' : 'Ontology building stopped'
    if (ontologyStepIdx != null) setPrepStep(ontologyStepIdx, 'error', store.locales === 'zh' ? '已停止' : 'Stopped')
    ontologyStepIdx = null
}

const setOntologyBatchSize = (size: number) => {
    model.value.ontologyBatchSize = Math.max(1, Math.min(50, size))
}

// ==================== 社区报告生成状态管理（支持暂停 / 断点续跑） ====================
interface ReportProgress {
    isRunning: boolean
    isPaused: boolean
    totalCommunities: number
    doneCommunities: number
    startTime: number | null
}

const reportProgress = ref<ReportProgress>({
    isRunning: false,
    isPaused: false,
    totalCommunities: 0,
    doneCommunities: 0,
    startTime: null
})

// 断点数据：已完成社区的签名 → 报告（续跑时按签名跳过，不重复调用大模型）
let reportResumeReports: Map<string, CommunityReport> | null = null
// 社区报告生成在底部状态栏中的步骤索引（停止时用于把该步骤标记为「已停止」）
let reportStepIdx: number | null = null

const saveReportProgress = () => {
    if (!reportProgress.value.startTime) return
    const progressToSave = {
        totalCommunities: reportProgress.value.totalCommunities,
        doneCommunities: reportProgress.value.doneCommunities,
        startTime: reportProgress.value.startTime,
        // 已完成的报告随断点一起保存，界面重载后仍可按签名续跑
        reports: reportResumeReports ? Array.from(reportResumeReports.values()) : []
    }
    localStorage.setItem('communityReportProgress', JSON.stringify(progressToSave))
}

/** 读取本地保存的社区报告断点（1 小时内有效）；命中则装载已完成报告供续跑（不改变运行状态） */
const loadReportProgress = () => {
    const saved = localStorage.getItem('communityReportProgress')
    if (saved) {
        try {
            const progress = JSON.parse(saved)
            if (progress.startTime && Date.now() - progress.startTime < 3600000) {
                reportProgress.value.totalCommunities = progress.totalCommunities || 0
                reportProgress.value.doneCommunities = progress.doneCommunities || 0
                reportProgress.value.startTime = progress.startTime
                reportResumeReports = new Map<string, CommunityReport>(
                    (progress.reports || [])
                        .filter((r: any) => r && r.signature)
                        .map((r: any) => [String(r.signature), r])
                )
                return true
            }
        } catch (e) {}
    }
    return false
}

const clearReportProgress = () => {
    localStorage.removeItem('communityReportProgress')
    reportResumeReports = null
    reportStepIdx = null
    reportProgress.value = {
        isRunning: false,
        isPaused: false,
        totalCommunities: 0,
        doneCommunities: 0,
        startTime: null
    }
}

const reportProgressPercent = computed(() => {
    if (reportProgress.value.totalCommunities === 0) return 0
    return Math.round((reportProgress.value.doneCommunities / reportProgress.value.totalCommunities) * 100)
})

const reportProgressText = computed(() => {
    return `生成报告: ${reportProgress.value.doneCommunities}/${reportProgress.value.totalCommunities} (${reportProgressPercent.value}%)`
})

/** 暂停报告生成：在社区之间停下（当前社区的推理会先跑完）；断点已保存，可随时继续 */
const pauseCommunityReports = () => {
    if (reportProgress.value.isRunning && !reportProgress.value.isPaused) {
        reportProgress.value.isPaused = true
        saveReportProgress()
        kb_state.value = store.locales === 'zh' ? '社区报告生成已暂停，点击"继续"按钮恢复' : 'Community report generation paused, click "Resume" to continue'
    }
}

/** 停止报告生成：丢弃断点（已生成的报告仍保留在报告列表中） */
const stopCommunityReports = () => {
    const wasActive = reportProgress.value.isRunning || reportProgress.value.isPaused
    reportProgress.value.isRunning = false
    reportProgress.value.isPaused = false
    if (reportStepIdx != null) {
        setPrepStep(reportStepIdx, 'error', store.locales === 'zh' ? '已停止' : 'Stopped')
        reportStepIdx = null
    }
    clearReportProgress()
    if (wasActive) kb_state.value = store.locales === 'zh' ? '社区报告生成已停止' : 'Community report generation stopped'
}

/** 继续报告生成：运行中的循环从暂停点自行恢复（不重入）；无活动循环时从本地断点续跑 */
const continueCommunityReports = async () => {
    if (reportProgress.value.isRunning && reportProgress.value.isPaused) {
        reportProgress.value.isPaused = false
        kb_state.value = store.locales === 'zh' ? '继续生成社区报告...' : 'Resuming community report generation...'
        return
    }
    if (loadReportProgress()) {
        kb_state.value = store.locales === 'zh'
            ? `从保存的进度恢复社区报告生成: ${reportProgressText.value}`
            : `Resuming community reports from saved progress: ${reportProgressText.value}`
        await generateCommunityReportsAction(undefined, { resume: true })
    } else {
        kb_state.value = store.locales === 'zh' ? '没有可恢复的社区报告进度，请重新生成' : 'No community report progress to resume'
    }
}

async function getModel(){
    const spec = buildKbSpec()
    try {
        const names = await kbAi.listModels(spec)
        if (names && names.length) {
            // 统一为 {name} 结构（兼容 configManager 的下拉渲染）
            model.value.list = names.map(name => ({ name }))
            // 模型列表加载后，自动恢复/设置嵌入模型
            autoSetEmbedModel()
            // 若对话/处理模型为空，回填第一个非嵌入模型（避免空 model 调用报 "model not found"）
            const nonEmbed = model.value.list.find((m: any) => !/embed|embedding/i.test(m.name || ''))
            if (!model.value.chat && nonEmbed) model.value.chat = nonEmbed.name
            if (!model.value.process && nonEmbed) model.value.process = nonEmbed.name
            // 同步回 store（仅当 store 中该来源尚未选择模型），便于其它模块复用
            const llmCfg = store.AIconfig?.llm
            const providerCfg = kbAi.getProviderConfig(llmCfg, spec.llmType)
            if (providerCfg && 'model' in providerCfg && !providerCfg.model && nonEmbed) {
                if (spec.llmType === 'custom' && llmCfg?.custom) {
                    // custom：getProviderConfig 返回合并副本，需写回权威来源对象（sources[activeIndex]）
                    const srcs = Array.isArray(llmCfg.custom.sources) ? llmCfg.custom.sources : []
                    const src = srcs[llmCfg.custom.activeIndex]
                    if (src) {
                        src.model = nonEmbed.name
                        if (!llmCfg.custom.model) llmCfg.custom.model = nonEmbed.name
                    }
                } else if (providerCfg) {
                    providerCfg.model = nonEmbed.name
                }
                store.saveConfig()
            }
        }
    } catch (error: any) {
        console.error('Fetch error:', error);
        const provider = kbAi.KB_PROVIDER_LABELS[spec.llmType]?.zh || spec.llmType
        const msg = store.locales === 'zh'
            ? `${provider} 未在运行或配置错误：${error?.message || error}`
            : `${spec.llmType} is not running or misconfigured: ${error?.message || error}`
        kb_state.value = msg
        // 之前只写状态栏，用户容易错过；模型列表拉取失败直接给提示
        ElMessage.error(msg)
    }
}

// 自动设置嵌入模型：若当前值无效，从列表中选取第一个匹配的嵌入模型
function autoSetEmbedModel() {
    if (!model.value.list || model.value.list.length === 0) return
    // 已被 .kb 或处理配置显式锁定：不自动改选，保证与已存向量维度一致
    if (embedPinned.value) return
    const embedPattern = /^(bge|text-embedding|ada-embedding|instructor|e5|gte|m3e)|embed|embedding/i
    const embedModels = model.value.list.filter((m: any) => embedPattern.test(m.name || ''))
    if (embedModels.length === 0) return

    // 1) 若当前 embed 值在列表中有效（已加载 .kb 的嵌入模型 或 已有效选择），保持不变
    const currentEmbed = model.value.embed
    if (currentEmbed && embedModels.some((m: any) => m.name === currentEmbed)) return

    // 2) 优先使用全局 AI 配置中该来源的默认嵌入模型（set.vue 中配置）
    const cfg = kbAi.getProviderConfig(store.AIconfig.llm, store.AIconfig.llm.type) || {}
    if (cfg.embed_model && embedModels.some((m: any) => m.name === cfg.embed_model)) {
        model.value.embed = cfg.embed_model
        return
    }

    // 3) 若 localStorage 中有之前保存的嵌入模型名且可用，使用它
    const savedEmbed = localStorage.getItem('knowrag_embed_model')
    if (savedEmbed && embedModels.some((m: any) => m.name === savedEmbed)) {
        model.value.embed = savedEmbed
        return
    }

    // 4) 否则选取第一个嵌入模型
    model.value.embed = embedModels[0].name
}

// 监听嵌入模型变化，持久化到 localStorage
watch(() => model.value.embed, (val) => {
    if (val) localStorage.setItem('knowrag_embed_model', val)
})

async function loadFolderFiles(rootPath?: string, switchToFile = true) {
    if (switchToFile) viewMode.value = 'file'
    isKbLoaded.value = false
    // 打开/切换文件夹（自动知识库模式）：解除嵌入模型锁定，恢复「跟随设置页默认嵌入模型」
    embedPinned.value = false
    files.value = []
    previewContent.value = ''
    documents.value = [{name: '全部'}]
    documentName.value = '全部'
    blocks.value = []
    questionBank.value = []
    fileSummaries.value.clear()
    resetScrollLoad()
    clearExtractProgress()
    clearBuildProgress()

    const root = rootPath || store.root
    if (!root) {
        kb_state.value = '未选择文件夹'
        return
    }

    const result = await getPlatform().fs.listTreeWithRelations(root, 3)
    if (!result || !result.fileList) {
        kb_state.value = '获取文件列表失败'
        return
    }

    const fileList = result.fileList.filter((f: any) => 
        f.type === 'file' && !isKbSidecarFile(f.path)
    )

    files.value = fileList.map((f: any) => ({
        label: f.label,
        path: f.path,
        extension: f.extension,
        size: f.size || 0,
        mtime: f.mtime || 0,
        content: '',
        // 正文是否已加载：初始化**不读文件内容**（见下方注释），按需读取后置 true
        contentLoaded: false,
        attributes: f.attributes || {}
    }))

    for (const f of files.value) {
        // 仅 Markdown 文档进入切片视图的文档下拉（切片只针对 .md）
        if ((f.extension || '').toLowerCase() !== '.md') continue
        const name = f.label && f.label.lastIndexOf('.') > 0 ? f.label.substring(0, f.label.lastIndexOf('.')) : f.label
        documents.value.push({ name })
    }

    // 初始化只处理元数据，**不读取任何文件内容**：
    // 此前这里对每个文件发一次 readFile（整篇内容经 IPC 回传），工作区文件多时（几千个文件
    // 就是几千次 IPC + 全文传输）打开知识库要等很久——这是「打开知识库很慢」的主因。
    // 现在正文改为**按需读取**：
    //  - 选中预览：previewFile() 只读这一个；
    //  - 切片 / 生成摘要：各自流程在用到时读（sliceOnly / readMdBody 均自带按需读取）；
    //  - 摘要状态统计：直接用 attributes（.md 的 frontmatter 由主进程只读文件头 8KB 得到）。
    for (const file of files.value) {
        const ext = (file.extension || '').toLowerCase()
        if (isPdfFile(ext)) {
            file.content = store.locales == 'zh' ? '[PDF文件 - 使用预览功能查看]' : '[PDF file - use the preview panel]'
            file.contentLoaded = true
            continue
        }
        if (isImageFile(ext)) {
            file.content = store.locales == 'zh' ? '[图片文件 - 运行「规范化」生成 OCR/VLM 识别稿]' : '[Image file - run Normalize to generate an OCR/VLM note]'
            file.contentLoaded = true
            continue
        }
        if (isMediaFile(ext)) {
            file.content = isAudioFile(ext)
                ? (store.locales == 'zh' ? '[音频文件 - 运行「规范化」生成 ASR 转写稿]' : '[Audio file - run Normalize to generate an ASR transcript]')
                : (store.locales == 'zh' ? '[视频文件 - 暂不直接切片，请先转为音频后规范化]' : '[Video file - not sliced directly; convert to audio before normalizing]')
            file.contentLoaded = true
            continue
        }
        // 摘要：优先用 attributes（不读正文也能拿到 frontmatter 摘要）
        extractFileSummary(file)
    }

    if (files.value.length > 0) {
        selectedFileIndex.value = 0
        // 只为初始预览读这一个文件（其余保持未加载，用到再读）
        await previewFile(0)
    }

    // 扫描 PDF/Word 文件的规范化状态（是否有同名 .md 文档）
    scanNormalizeStatus()
    // 扫描文件摘要状态（刚加载/重载文件夹后刷新；未切片时 total 为 0，摘要提示栏不显示）
    scanSummaryStatus()
    // 文件列表就绪后检测一次文件变更（刷新文件行徽标）
    scheduleFileViewChangeCheck()

    await scanKnowledgeBases()
    return files.value
}

function extractFileSummary(file: any) {
    // 优先 attributes（主进程只读文件头 8KB 得到的 frontmatter）：初始化不读正文也能拿到摘要
    if (file.attributes && (file.attributes.summary || file.attributes.摘要 || file.attributes.abstract)) {
        const summary = file.attributes.summary || file.attributes.摘要 || file.attributes.abstract
        fileSummaries.value.set(file.path, {
            content: summary.toString().trim(),
            vector: null
        })
        return
    }

    if (!file.content || typeof file.content !== 'string') return
    
    const yamlMatch = file.content.match(/^---\s*\n([\s\S]*?)\n---\s*\n/)
    if (yamlMatch) {
        const yamlContent = yamlMatch[1]
        const summaryMatch = yamlContent.match(/^(摘要|summary|abstract):\s*(.+)$/mi)
        if (summaryMatch && summaryMatch[2]) {
            const summary = summaryMatch[2].trim()
            fileSummaries.value.set(file.path, {
                content: summary,
                vector: null
            })
            return
        }
    }
}

function getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message
    } else if (typeof error === 'string') {
        return error
    } else if (error && typeof error === 'object' && 'message' in error) {
        return String((error as any).message)
    } else {
        return '未知错误'
    }
}

/** 清洗 LLM 输出的 JSON 文本（处理非法转义/控制字符），使其可被 JSON.parse */
function cleanLlmJson(raw: string): string {
    // 1. 去除不可见控制字符（除 \t \r \n）
    let s = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    // 2. 修复 \u{...}（ES6 码点转义，JSON 不支持）→ 还原字符
    s = s.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_: string, hex: string) => {
        try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return '' }
    })
    // 3. 修复非法 \uXXXX（\u 后不足 4 位十六进制或非十六进制）
    s = s.replace(/\\(?=u[^0-9a-fA-F]|u[0-9a-fA-F]{0,3}[^0-9a-fA-F])/g, '\\\\')
    // 4. 修复 C 风格 \xNN → 还原为字符
    s = s.replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    // 5. 修复其它非法转义：\ 后跟非 JSON 合法转义字符 → 保留为字面量（双写）
    s = s.replace(/\\(?!["\\\\\/bfnrtu]|u[0-9a-fA-F]{4})/g, '\\\\')
    return s
}

/** 从 LLM 输出中安全解析 JSON（提取首个 {...} 块，多重清洗 + 兜底），失败返回 null */
function safeParseLlmJson(content: string): any {
    if (!content) return null
    const m = content.match(/\{[\s\S]*\}/)
    if (!m) return null
    const cleaned = cleanLlmJson(m[0])
    try { return JSON.parse(cleaned) } catch {
        // 激进兜底：剥离所有转义反斜杠
        try { return JSON.parse(cleaned.replace(/\\(.)/g, '$1')) } catch { return null }
    }
}

const openFolder = async function() {
    try {
        const picked = await getPlatform().dialog.pickDirectory()
        if (!picked) {
            kb_state.value = '未选择文件夹'
            return
        }

        // 注册为工作区并设为当前工作区
        store.addRoot(picked)

        await loadFolderFiles(store.root)
        await loadKnowledgeBases()
    } catch (error) {
        console.error('打开文件夹失败', error)
        kb_state.value = '打开文件夹失败'
    }
}

// ==================== 知识库路径选择器（与 home 的工作区选择同口径）====================
// 点 mt-path 不再直接弹系统文件夹框：先列出已打开过的工作区（store.roots），
// 选中即切过去；想加新目录再点「选择新文件夹…」走系统对话框。
const showPathPicker = ref(false)
/** 可选工作区：工作区注册表 + 当前根（去重、保序；当前根可能还没登记） */
const workspaceOptions = computed<Array<{ path: string; name: string }>>(() => {
    const out: Array<{ path: string; name: string }> = []
    const push = (p: any) => {
        const v = String(p || '').trim()
        if (!v || out.some((o) => o.path === v)) return
        const parts = v.split(/[\\/]/).filter(Boolean)
        out.push({ path: v, name: parts[parts.length - 1] || v })
    }
    ;(Array.isArray(store.roots) ? store.roots : []).forEach(push)
    push(store.root)
    return out
})
/** 打开/关闭路径选择器；与知识库版本菜单互斥，避免两个浮层叠在一起 */
function togglePathPicker(): void {
    showPathPicker.value = !showPathPicker.value
    if (showPathPicker.value) showKbMenu.value = false
}
// 反向互斥：点开知识库版本菜单时收起路径选择器（否则两个 .mt-menu 会同时展开）
watch(showKbMenu, (open) => { if (open) showPathPicker.value = false })
/** 切到已打开的工作区：登记为当前根，再重新载入文件与知识库列表 */
async function switchWorkspace(path: string): Promise<void> {
    showPathPicker.value = false
    const target = String(path || '').trim()
    if (!target || target === String(store.root || '').trim()) return
    try {
        // 已登记过就用 setActiveRoot（保留 roots 顺序、清掉远端目录状态）；新目录走 addRoot
        if (Array.isArray(store.roots) && store.roots.includes(target)) store.setActiveRoot(target)
        else store.addRoot(target)
        // 与 init 同一套顺序：载入文件（会清空切片/问题库等旧数据）→ 重扫 .kb 列表 → 回到自动知识库
        await loadFolderFiles(store.root)
        await scanKnowledgeBases()
        selectedKbIndex.value = 0
        lastLoadedKbPath = null
        await loadKnowledgeBases(0)
        const zh = store.locales === 'zh'
        ElMessage.success(zh ? `已切换到工作区：${rootFolderName.value}` : `Switched workspace: ${rootFolderName.value}`)
    } catch (error) {
        console.error('切换工作区失败', error)
        ElMessage.error(store.locales === 'zh' ? '切换工作区失败' : 'Failed to switch workspace')
    }
}
/** 选择一个新的文件夹（系统对话框）：注册为工作区并作为当前根 */
async function pickNewFolder(): Promise<void> {
    showPathPicker.value = false
    await openFolder()
}

const sliceOnly = async function(noSwitch?: boolean, onProgress?: (detail: string) => void, options?: { preserveQuestions?: boolean }) {
    const preserveQuestions = options?.preserveQuestions !== false
    const trackStandalone = !prepState.active
    const standalonePath = trackStandalone ? processingStatusPath.value : ''
    if (trackStandalone) {
        reportStageActivity(
            'slice', 'running', 'running',
            store.locales === 'zh' ? '切片' : 'Slice',
            store.locales === 'zh' ? '正在读取文件并切片…' : 'Reading files and slicing…',
            undefined,
            undefined,
            standalonePath,
        )
    }
    // 后台任务（路线图 2.4）：知识库构建注册为 kb-build job，进度实时上报
    let kbJob: string | null = null
    try {
        if (aikmDsh?.jobs?.start) {
            const j = await aikmDsh.jobs.start('kb-build', 'kb-build', store.locales === 'zh' ? '知识库切片' : 'KB Slicing')
            kbJob = j.id
        }
    } catch { /* 无桌面环境时忽略 */ }
    try {
        let { fileList } = await aikmIpc.invoke("getFilesRelation", store.root, 3);
        
        files.value = fileList
            .filter((obj: any) => obj.type === 'file' && !isKbSidecarFile(obj.path))
            .map((obj: any, index: number) => {
                return { ...obj };
            });
        // 扫描 PDF/Word 文件的规范化状态
        scanNormalizeStatus()
        kb_state.value = "读取到" + files.value.length + "个文件。正在处理...";
        isKbLoaded.value = false
        documents.value = [{name:'全部'}];
        // 备份现有切片，用于增量复用向量（必须在清空前构建）
        const existingBlocksByPath = new Map<string, any[]>()
        for (const b of blocks.value) {
            if (!existingBlocksByPath.has(b.filePath)) existingBlocksByPath.set(b.filePath, [])
            existingBlocksByPath.get(b.filePath)!.push(b)
        }
        // 重新切片会重建切片 ID；内容未变的切片沿用旧 ID，其问题可以继续保留，避免增量更新清空整个题库。
        const previousQuestions = preserveQuestions ? questionBank.value.slice() : []
        blocks.value = [];
        questionBank.value = [];
        fileSummaries.value.clear();
        resetScrollLoad();
        clearExtractProgress();
        clearBuildProgress();
        
        for (let i = 0; i < files.value.length; i++) {
            try {
                // 仅对 Markdown 文档进行切片，其他格式（PDF/Word/图片/txt 等）跳过
                if ((files.value[i].extension || '').toLowerCase() !== '.md') {
                    continue
                }
                let result: any = await getPlatform().fs.readText(files.value[i].path);
                
                let fileContent = result;
                if (typeof result === 'object' && result !== null) {
                    if (result.success === false) {
                        kb_state.value = `文件 ${files.value[i].label} 读取失败: ${result.error}`;
                        continue;
                    }
                    fileContent = result.content || '';
                }
                
                if (fileContent != undefined) {
                    files.value[i].content = fileContent;
                    extractFileSummary(files.value[i]);
                    documents.value.push({
                        name: files.value[i].label.substring(0, files.value[i].label.lastIndexOf('.')),
                    });
                    
                    let contentWithoutYaml = stripFrontmatter(fileContent);
                    
                    let block = [];
                    let strategyLabel = '标识符'
                    
                    if (model.value.sliceStrategy === '智能') {
                        block = splitByHeadings(contentWithoutYaml);
                        strategyLabel = '智能'
                        kb_state.value = `文件 ${files.value[i].label} 使用智能策略，识别到 ${block.length} 个一级标题段落`;
                    } else if (model.value.sliceStrategy === '结构') {
                        block = splitStructuredMarkdown(contentWithoutYaml, model.value.sliceMaxChars);
                        strategyLabel = '结构'
                        kb_state.value = `文件 ${files.value[i].label} 使用结构策略，按标题与原子块打包为 ${block.length} 个片段`;
                    } else if (model.value.sliceStrategy === '语义') {
                        try {
                            block = await semanticSplitText(
                                contentWithoutYaml,
                                async (texts: string[]) => {
                                    const embs = await kbEmbed(texts)
                                    if (!embs || embs.length !== texts.length) {
                                        throw new Error("向量化处理错误，请检查嵌入模型。")
                                    }
                                    return embs
                                },
                                model.value.sliceMaxChars,
                                model.value.semanticSplitThreshold,
                            )
                            strategyLabel = '语义'
                            kb_state.value = `文件 ${files.value[i].label} 使用语义策略，识别到 ${block.length} 个主题片段`;
                        } catch (semanticError) {
                            console.warn('语义切分失败，回退到标识符切分:', semanticError)
                            block = contentWithoutYaml.split(/(?:\r?\n){3,}/);
                            strategyLabel = '标识符'
                            kb_state.value = `文件 ${files.value[i].label} 语义切分失败，回退到标识符策略`;
                        }
                    } else {
                        block = contentWithoutYaml.split(/(?:\r?\n){3,}/);
                        strategyLabel = '标识符'
                        kb_state.value = `文件 ${files.value[i].label} 使用标识符策略，切分为 ${block.length} 个段落`;
                    }
                    
                    block = block.filter((para: string) => para.trim().length > 0);
                    // 第二步：应用大小上限 + 相邻重叠（overlap 仅用于向量化，不改变展示原文）
                    const sliced = applyOverlapAndLimit(block, model.value.sliceMaxChars, model.value.sliceOverlapChars);
                    
                    const procMsg = "读取到" + files.value.length + "个文件，正在切分第" + (i + 1) + "个文件并向量化。";
                    kb_state.value = procMsg;
                    onProgress?.(procMsg);
                    
                    if (sliced.length > 0) {
                        try {
                            const filePath = files.value[i].path;

                            // 第三步：幂等增量 —— 复用未变化切片的向量
                            const existingHashToBlock = new Map<string, any>();
                            const existingFileBlocks = existingBlocksByPath.get(filePath) || [];
                            for (const eb of existingFileBlocks) {
                                if (eb.contentHash) existingHashToBlock.set(eb.contentHash, eb);
                            }

                            const toEmbedSlices: { text: string; overlapText: string }[] = [];
                            let reusedCount = 0;

                            for (const s of sliced) {
                                const hash = hashContent(s.text);
                                const prev = existingHashToBlock.get(hash);
                                if (prev) {
                                    // 内容未变化：复用切片/推理状态，保留原 id 以维持本体关联
                                    blocks.value.push({
                                        id: prev.id,
                                        filePath: filePath,
                                        label: files.value[i].label.substring(0, files.value[i].label.lastIndexOf('.')),
                                        path: filePath,
                                        extension: files.value[i].extension,
                                        A: s.text,
                                        A_overlap: s.overlapText,
                                        A_vector: prev.A_vector,
                                        Q: prev.Q || '问题未推理',
                                        Q_vector: prev.Q_vector || [],
                                        p: 0,
                                        state: false,
                                        show: 'A',
                                        contentHash: hash,
                                    });
                                    reusedCount++;
                                    scheduleRefreshAtlas(120);
                                } else {
                                    toEmbedSlices.push(s);
                                }
                            }

                            // 第四步：新切片暂不向量化（由"向量化"按钮统一生成嵌入）

                            for (let bi = 0; bi < toEmbedSlices.length; bi++) {
                                const s = toEmbedSlices[bi];
                                blocks.value.push({
                                    id: shortId('block'),
                                    filePath: filePath,
                                    label: files.value[i].label.substring(0, files.value[i].label.lastIndexOf('.')),
                                    path: filePath,
                                    extension: files.value[i].extension,
                                    A: s.text,
                                    A_overlap: s.overlapText,
                                    A_vector: [],
                                    Q: '问题未推理',
                                    Q_vector: [],
                                    p: 0,
                                    state: false,
                                    show: 'A',
                                    contentHash: hashContent(s.text),
                                });
                                scheduleRefreshAtlas(120);
                            }

                            if (reusedCount > 0) {
                                kb_state.value = `文件 ${files.value[i].label}(${strategyLabel})：复用 ${reusedCount} 个切片，新增 ${toEmbedSlices.length} 个待向量化`;
                            }
                        } catch (embedError) {
                            console.error("向量化处理失败:", embedError);
                            kb_state.value = `文件 ${files.value[i].label} 向量化失败`;
                            continue;
                        }
                    } else {
                        kb_state.value = `文件 ${files.value[i].label} 没有可切片的内容`;
                    }
                }
            } catch (fileError) {
                console.error("文件读取失败:", fileError);
                kb_state.value = `文件 ${files.value[i].label} 读取失败`;
                continue;
            }
            // 实时进度：已处理文件数 + 累计切片数
            if (onProgress) {
                const processed = i + 1
                const totalMd = files.value.filter((f: any) => (f.extension || '').toLowerCase() === '.md').length
                onProgress?.(store.locales === 'zh'
                    ? `正在处理 ${processed}/${totalMd} 个文件，已生成 ${blocks.value.length} 个切片...`
                    : `Processing ${processed}/${totalMd} files, ${blocks.value.length} slices so far...`)
            }
            // 任务进度（路线图 2.4）：按已处理文件数上报
            if (kbJob && aikmDsh?.jobs?.progress) {
                try {
                    const done = files.value.filter((f: any) => (f.extension || '').toLowerCase() === '.md').length
                    const pct = done > 0 ? Math.min(99, Math.round(((i + 1) / done) * 100)) : null
                    aikmDsh.jobs.progress(kbJob, pct, `处理文件 ${i + 1}/${files.value.length}`)
                } catch { /* 忽略 */ }
            }
        }
        kb_state.value = store.locales === 'zh' ? `切片完成：共 ${blocks.value.length} 个切片，点击向量化按钮生成嵌入` : `Slicing done: ${blocks.value.length} slices, click embed to vectorize`;
        if (previousQuestions.length) {
            const nextBlockIds = new Set<string>(blocks.value.map((b: any) => String(b.id)))
            questionBank.value = keepQuestionsForBlocks(previousQuestions, nextBlockIds)
        }
        if (trackStandalone) {
            reportStageActivity(
                'slice', 'completed', 'done',
                store.locales === 'zh' ? '切片' : 'Slice',
                store.locales === 'zh' ? `切片完成：共 ${blocks.value.length} 个切片` : `Sliced: ${blocks.value.length} blocks`,
                100,
                undefined,
                standalonePath,
            )
        }
        // 切片完成后刷新摘要状态（blocks 已就绪，可判断哪些已切片文档缺少摘要）
        scanSummaryStatus();
        
        if (!noSwitch) viewMode.value = 'slice'
        if (kbJob && aikmDsh?.jobs?.complete) {
            try { aikmDsh.jobs.complete(kbJob, { slices: blocks.value.length }) } catch { /* 忽略 */ }
        }
    } catch (globalError) {
        console.error("处理过程中发生全局错误:", globalError);
        kb_state.value = `处理失败`;
        if (trackStandalone) {
            reportStageActivity(
                'slice', 'failed', 'failed',
                store.locales === 'zh' ? '切片' : 'Slice',
                store.locales === 'zh' ? '切片失败' : 'Slicing failed',
                undefined,
                String((globalError as any)?.message || globalError),
                standalonePath,
            )
        }
        if (kbJob && aikmDsh?.jobs?.fail) {
            try { aikmDsh.jobs.fail(kbJob, `处理失败: ${(globalError as any)?.message || globalError}`) } catch { /* 忽略 */ }
        }
    }
}

// ==================== 向量化阶段（与切片分离） ====================
/**
 * `.kb` 3.2：向量只存 `.kbdb`，内存里的切片没有 A_vector。
 * 这类库在界面上仍应视为「已向量化」（向量由检索时按候选回填），否则会误报未向量化并触发全量重嵌入。
 */
const kbVectorStoreBacked = ref(false)
/** 向量库里的向量条数（3.2）：只有 ≥ 当前切片数才算"已向量化"，新增文件后不会误判就绪 */
const kbVectorStoreCount = ref(0)
// 已切片且已向量化的切片数
const embeddedCount = computed(() => {
    if (kbVectorStoreBacked.value) return Math.min(kbVectorStoreCount.value, blocks.value.length)
    return blocks.value.filter((b: any) => b.A_vector && b.A_vector.length > 0).length
})
/** 处理面板与处理计划使用的向量覆盖：兼容 3.2 只把向量放在 .kbdb、内存切片不带 A_vector 的情况。 */
const vectorCoverageCount = computed(() => {
    const inMemory = blocks.value.filter((b: any) => b.A_vector && b.A_vector.length > 0).length
    if (!kbVectorStoreBacked.value) return inMemory
    return Math.max(inMemory, Math.min(kbVectorStoreCount.value, blocks.value.length))
})
/** 还没有任何已推理问题的切片数（问题以题库记录为准，不再依赖切片上的旧 Q 字段）。 */
const missingQuestionBlockCount = computed(() => {
    const covered = new Set<string>()
    for (const q of questionBank.value as any[]) {
        if (!q || q.status === 'merged' || q.origin !== 'reasoned' || !q.srcBlockId) continue
        covered.add(String(q.srcBlockId))
    }
    return blocks.value.filter((b: any) => b.id && !covered.has(String(b.id))).length
})
// 切片阶段是否完成（存在切片数据）
const isSliced = computed(() => blocks.value.length > 0)
// 向量化阶段是否完成（所有切片都已向量化；向量库承载时按库里条数判断）
const isEmbedded = computed(() => {
    if (kbVectorStoreBacked.value) {
        return blocks.value.length > 0 && kbVectorStoreCount.value >= blocks.value.length
    }
    return blocks.value.length > 0 && blocks.value.every((b: any) => b.A_vector && b.A_vector.length > 0)
})

/** 加工状态的统一 key：已保存版本用 .kb 路径；未保存的自动知识库用 auto:<工作区> */
const processingStatusPath = computed(() => {
    const saved = currentKbPath.value || lastLoadedKbPath || ''
    if (saved) return normalizeKbProcessingPath(saved)
    return store.root ? 'auto:' + normalizeKbProcessingPath(store.root) : ''
})

/** 当前知识库的静态概况，用于与实时状态合并出健康判断 */
const currentProcessingSummary = computed<KbSavedSummary>(() => {
    const kb: any = knowledgeBases.value[selectedKbIndex.value]
    const savedTime = kb?.config?.timestamp ? new Date(kb.config.timestamp).getTime() : 0
    return {
        path: processingStatusPath.value,
        fileCount: Number(kb?.metadata?.fileCount ?? files.value.length) || 0,
        blockCount: Number(kb?.metadata?.blockCount ?? blocks.value.length) || 0,
        hasEmbeddings: kb?.metadata ? !!kb.metadata.hasEmbeddings : isEmbedded.value,
        questionCount: Number(kb?.metadata?.questionCount ?? questionBank.value.length) || 0,
        entityCount: Number(kb?.ontology?.entities ?? globalEntities.value.size) || 0,
        communityCount: Number(kb?.ontology?.communityCount ?? communityResult.value?.count) || 0,
        reportCount: Number(kb?.ontology?.communityReportCount ?? communityReports.value.length) || 0,
        ...(savedTime ? { saveTime: savedTime } : {}),
    }
})

// 向量化：对未向量化的切片批量嵌入
const embedBlocks = async function(onProgress?: (detail: string) => void) {
    if (blocks.value.length === 0) {
        kb_state.value = store.locales === 'zh' ? '没有切片数据，请先切片' : 'No slices, please slice first'
        return
    }
    const trackStandalone = !prepState.active
    const standalonePath = trackStandalone ? processingStatusPath.value : ''

    const toEmbed: { index: number; text: string }[] = []
    for (let i = 0; i < blocks.value.length; i++) {
        const b = blocks.value[i]
        if (!b.A_vector || b.A_vector.length === 0) {
            toEmbed.push({ index: i, text: b.A_overlap || b.A })
        }
    }

    if (toEmbed.length === 0) {
        kb_state.value = store.locales === 'zh' ? '所有切片均已向量化' : 'All slices already embedded'
        if (trackStandalone) {
            reportStageActivity(
                'embed', 'completed', 'done',
                store.locales === 'zh' ? '向量化' : 'Embed',
                store.locales === 'zh' ? '所有切片均已向量化' : 'All slices already embedded',
                100,
                undefined,
                standalonePath,
            )
        }
        return
    }

    kb_state.value = store.locales === 'zh' ? `正在向量化 ${toEmbed.length} 个切片...` : `Embedding ${toEmbed.length} slices...`
    if (trackStandalone) {
        reportStageActivity(
            'embed', 'running', 'running',
            store.locales === 'zh' ? '向量化' : 'Embed',
            store.locales === 'zh' ? `正在向量化 ${toEmbed.length} 个切片…` : `Embedding ${toEmbed.length} slices…`,
            0,
            undefined,
            standalonePath,
        )
    }
    const BATCH = 10
    for (let start = 0; start < toEmbed.length; start += BATCH) {
        const batch = toEmbed.slice(start, start + BATCH)
        try {
            const embeddings = await kbEmbed(batch.map(x => x.text))
            if (!embeddings || embeddings.length !== batch.length) {
                throw new Error("向量化处理错误，请检查嵌入模型。");
            }
            for (let j = 0; j < batch.length; j++) {
                blocks.value[batch[j].index].A_vector = embeddings[j]
            }
            const done = Math.min(start + BATCH, toEmbed.length)
            const embedMsg = store.locales === 'zh' ? `已向量化 ${done}/${toEmbed.length} 个切片` : `Embedded ${done}/${toEmbed.length} slices`
            kb_state.value = embedMsg
            onProgress?.(embedMsg)
            if (trackStandalone) {
                reportStageActivity(
                    'embed', 'running', 'running',
                    store.locales === 'zh' ? '向量化' : 'Embed',
                    embedMsg,
                    Math.round((done / toEmbed.length) * 100),
                    undefined,
                    standalonePath,
                )
            }
            scheduleRefreshAtlas(120)
        } catch (embedError) {
            console.error("向量化处理失败:", embedError);
            kb_state.value = `向量化失败: ${embedError}`
            if (trackStandalone) {
                reportStageActivity(
                    'embed', 'failed', 'failed',
                    store.locales === 'zh' ? '向量化' : 'Embed',
                    store.locales === 'zh' ? '向量化处理失败，请检查嵌入模型' : 'Embedding failed; check the embedding model',
                    undefined,
                    String((embedError as any)?.message || embedError),
                    standalonePath,
                )
            }
            return
        }
    }
    kb_state.value = store.locales === 'zh' ? `向量化完成：共 ${toEmbed.length} 个切片` : `Embedding done: ${toEmbed.length} slices`
    if (trackStandalone) {
        reportStageActivity(
            'embed', 'completed', 'done',
            store.locales === 'zh' ? '向量化' : 'Embed',
            store.locales === 'zh' ? `向量化完成：共 ${toEmbed.length} 个切片` : `Embedding done: ${toEmbed.length} slices`,
            100,
            undefined,
            standalonePath,
        )
    }
}

// ==================== 自动准备知识库（提问前自动切片/向量化） ====================
// 自动预处理状态：在问答区域下方实时显示执行状态
const prepState = reactive({
    active: false,
    steps: [] as { step: string; status: 'pending' | 'running' | 'done' | 'error'; detail: string }[]
})

const resetPrepState = () => {
    prepState.active = false
    prepState.steps = []
}

const setPrepStep = (index: number, status: 'pending' | 'running' | 'done' | 'error', detail: string) => {
    if (prepState.steps[index]) {
        prepState.steps[index].status = status
        prepState.steps[index].detail = detail
    }
}

// 向状态栏追加一个步骤（供自动构建本体等使用），返回步骤索引
const prepPushStep = (step: string): number => {
    prepState.steps.push({ step, status: 'running', detail: '' })
    return prepState.steps.length - 1
}

// ==================== 统一加工状态上报（供版本列表 / 问答界面跨页面显示） ====================
function stageKeyOfStepLabel(label: string): KbStageKey | null {
    const s = String(label || '')
    if (/报告|report/i.test(s)) return 'reports'
    if (/社区|communit/i.test(s)) return 'communities'
    if (/本体|ontolog/i.test(s)) return 'ontology'
    if (/独立性|审核|independen|review/i.test(s)) return 'review'
    if (/问题|提取|question|extract/i.test(s)) return 'questions'
    if (/向量|embed/i.test(s)) return 'embed'
    if (/切片|slice|读取文件|检测变更|变更/i.test(s)) return 'slice'
    if (/转化|转换|convert|规范化|normalize/i.test(s)) return 'convert'
    return null
}

function stageRank(state: KbStageState): number {
    if (state === 'failed') return 4
    if (state === 'running') return 3
    if (state === 'done') return 2
    if (state === 'skipped' || state === 'unknown') return 1
    return 0
}

let prepWasActive = false
let prepJobPath = ''

function reportPrepStateProcessing() {
    if (!prepState.active) {
        if (!prepWasActive) return
        prepWasActive = false
        if (!prepState.steps.length) return
    } else {
        if (!prepWasActive) prepJobPath = processingStatusPath.value
        prepWasActive = true
    }
    const path = prepJobPath || processingStatusPath.value
    if (!path) return
    const steps = prepState.steps
    const stages = deriveSavedKbStages(currentProcessingSummary.value)
    for (const step of steps) {
        const key = stageKeyOfStepLabel(step.step)
        if (!key) continue
        const target = stages.find((stage) => stage.key === key)
        if (!target) continue
        const state: KbStageState = step.status === 'error'
            ? 'failed'
            : step.status === 'running'
                ? 'running'
                : step.status === 'done' ? 'done' : 'pending'
        if (stageRank(state) >= stageRank(target.state)) {
            target.state = state
            if (step.detail) target.detail = step.detail
        }
    }
    const runningStep = [...steps].reverse().find((step) => step.status === 'running')
    const errorStep = [...steps].reverse().find((step) => step.status === 'error')
    const lastStep = steps[steps.length - 1]
    const current = runningStep || errorStep || lastStep
    const done = steps.filter((step) => step.status === 'done').length
    const state: KbJobState = prepState.active || runningStep
        ? 'running'
        : errorStep
            ? 'failed'
            : steps.some((step) => step.status === 'done') ? 'completed' : 'cancelled'
    reportKbProcessingStatus(path, {
        state,
        stages,
        ...(current && stageKeyOfStepLabel(current.step) ? { currentStage: stageKeyOfStepLabel(current.step)! } : {}),
        ...(current ? { currentLabel: current.step, detail: current.detail || current.step } : {}),
        progress: state === 'completed' ? 100 : (steps.length ? Math.round((done / steps.length) * 100) : undefined),
        ...(state === 'failed' ? { error: errorStep?.detail || errorStep?.step || 'FAILED' } : {}),
    })
}

watch(
    () => `${prepState.active}|${prepState.steps.map((step) => `${step.step}:${step.status}:${step.detail}`).join('\u0001')}`,
    reportPrepStateProcessing,
)

function reportStageActivity(
    stageKey: KbStageKey,
    state: KbJobState,
    stageState: KbStageState,
    label: string,
    detail: string,
    progress?: number,
    error?: string,
    pathOverride?: string,
) {
    const path = pathOverride || processingStatusPath.value
    if (!path) return
    const stages = deriveSavedKbStages(currentProcessingSummary.value)
    const target = stages.find((stage) => stage.key === stageKey)
    if (target) {
        target.state = stageState
        if (detail) target.detail = detail
    }
    reportKbProcessingStatus(path, {
        state,
        stages,
        currentStage: stageKey,
        currentLabel: label,
        detail,
        ...(progress !== undefined ? { progress } : {}),
        ...(error ? { error } : {}),
    })
}

let extractWasActive = false
let extractJobPath = ''
watch(
    () => `${extractProgress.value.isRunning}|${extractProgress.value.isPaused}|${extractProgress.value.currentIndex}|${extractProgress.value.totalCount}`,
    () => {
        const progress = extractProgress.value
        const active = progress.isRunning || progress.isPaused
        if (prepState.active) {
            extractWasActive = active
            return
        }
        if (active) {
            if (!extractWasActive) extractJobPath = processingStatusPath.value
            extractWasActive = true
            reportStageActivity(
                'questions',
                progress.isPaused ? 'paused' : 'running',
                'running',
                store.locales === 'zh' ? '提取问题' : 'Extract questions',
                extractProgressText.value,
                extractProgressPercent.value,
                undefined,
                extractJobPath,
            )
            return
        }
        if (!extractWasActive) return
        extractWasActive = false
        const finished = progress.totalCount > 0 && progress.currentIndex >= progress.totalCount
        reportStageActivity(
            'questions',
            finished ? 'completed' : 'cancelled',
            finished ? 'done' : 'pending',
            store.locales === 'zh' ? '提取问题' : 'Extract questions',
            finished ? (store.locales === 'zh' ? '问题提取完成' : 'Question extraction done') : extractProgressText.value,
            finished ? 100 : extractProgressPercent.value,
            undefined,
            extractJobPath,
        )
    },
)

let buildWasActive = false
let buildJobPath = ''
watch(
    () => `${buildProgress.value.isRunning}|${buildProgress.value.isPaused}|${buildProgress.value.currentBatchIndex}|${buildProgress.value.totalBatches}`,
    () => {
        const progress = buildProgress.value
        const active = progress.isRunning || progress.isPaused
        if (prepState.active) {
            buildWasActive = active
            return
        }
        if (active) {
            if (!buildWasActive) buildJobPath = processingStatusPath.value
            buildWasActive = true
            reportStageActivity(
                'ontology',
                progress.isPaused ? 'paused' : 'running',
                'running',
                store.locales === 'zh' ? '构建本体' : 'Build ontology',
                buildProgressText.value,
                buildProgressPercent.value,
                undefined,
                buildJobPath,
            )
            return
        }
        if (!buildWasActive) return
        buildWasActive = false
        const finished = progress.totalBatches > 0 && progress.currentBatchIndex >= progress.totalBatches
        reportStageActivity(
            'ontology',
            finished ? 'completed' : 'cancelled',
            finished ? 'done' : 'pending',
            store.locales === 'zh' ? '构建本体' : 'Build ontology',
            finished ? (store.locales === 'zh' ? '本体构建完成' : 'Ontology build done') : buildProgressText.value,
            finished ? 100 : buildProgressPercent.value,
            undefined,
            buildJobPath,
        )
    },
)

let reportWasActive = false
let reportJobPath = ''
watch(
    () => `${reportProgress.value.isRunning}|${reportProgress.value.isPaused}|${reportProgress.value.doneCommunities}|${reportProgress.value.totalCommunities}`,
    () => {
        const progress = reportProgress.value
        const active = progress.isRunning || progress.isPaused
        if (prepState.active) {
            reportWasActive = active
            return
        }
        if (active) {
            if (!reportWasActive) reportJobPath = processingStatusPath.value
            reportWasActive = true
            reportStageActivity(
                'reports',
                progress.isPaused ? 'paused' : 'running',
                'running',
                store.locales === 'zh' ? '生成报告' : 'Generate reports',
                reportProgressText.value,
                reportProgressPercent.value,
                undefined,
                reportJobPath,
            )
            return
        }
        if (!reportWasActive) return
        reportWasActive = false
        const finished = progress.totalCommunities > 0 && progress.doneCommunities >= progress.totalCommunities
        reportStageActivity(
            'reports',
            finished ? 'completed' : 'cancelled',
            finished ? 'done' : 'pending',
            store.locales === 'zh' ? '生成报告' : 'Generate reports',
            finished ? (store.locales === 'zh' ? '社区报告完成' : 'Community reports done') : reportProgressText.value,
            finished ? 100 : reportProgressPercent.value,
            undefined,
            reportJobPath,
        )
    },
)

const processingNoticeNow = ref(Date.now())
let processingNoticeClock: ReturnType<typeof setInterval> | null = null
onMounted(() => {
    processingNoticeClock = setInterval(() => { processingNoticeNow.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => {
    if (processingNoticeClock) clearInterval(processingNoticeClock)
})

// 长任务保活（安卓前台服务 + 进度通知）：知识库动辄几分钟，退到后台不能被杀。
// 只要还有执行中的步骤就保持通知，全部结束（或出错 / 停止）后收起。其它平台为空操作。
watch(() => prepState.active, (active) => {
    if (active) {
        beginLongTask({
            title: store.locales === 'zh' ? '知识库' : 'Knowledge processing',
            text: prepState.steps.find((s) => s.status === 'running')?.detail || '',
            indeterminate: true,
        })
    } else {
        endLongTask()
    }
})

watch(
    () => prepState.steps.map((s) => `${s.status}:${s.detail}`).join('|'),
    () => {
        if (!prepState.active) return
        const running = prepState.steps.filter((s) => s.status === 'running')
        if (!running.length) return
        const done = prepState.steps.filter((s) => s.status === 'done').length
        const total = Math.max(1, prepState.steps.length)
        // 粗粒度进度（按步骤数）+ 当前步骤的实时文案
        updateLongTask({
            text: running[running.length - 1].detail || '',
            progress: Math.min(99, Math.round((done / total) * 100)),
            indeterminate: prepState.steps.length <= 1 && !running[running.length - 1].detail,
        })
    }
)

/** 继续未完成的处理（优先问题提取，其次本体构建，最后社区报告） */
const continuePendingWork = async () => {
    if (extractProgress.value.isPaused) {
        await continueExtract()
    } else if (buildProgress.value.isPaused) {
        await continueBuildOntology()
    } else if (reportProgress.value.isPaused) {
        await continueCommunityReports()
    }
}

/**
 * 提问前确保知识库已切片/向量化：
 * - 未切片时自动执行 sliceOnly()
 * - 切片后仍有未向量化切片时自动执行 embedBlocks()
 * - 全程在问答下方显示执行状态，就绪后返回 true 继续提问
 */
const ensureKbReady = async (): Promise<boolean> => {
    // 已就绪（已切片且已向量化）直接通过，不打扰用户
    if (isSliced.value && isEmbedded.value) return true

    // 自动准备进行中：避免并发切片/向量化导致状态错乱
    if (prepState.active) {
        ElMessage.info(store.locales == 'zh' ? '正在自动准备知识库，请稍候...' : 'Auto-preparing KB, please wait...')
        return false
    }

    // 未选择文件夹无法自动切片
    if (!store.root) {
        ElMessage.warning(store.locales == 'zh' ? '请先选择知识库文件夹' : 'Please select a knowledge base folder first')
        return false
    }

    resetPrepState()
    prepState.active = true
    // 自动准备期间抑制 ElMessage 弹窗（底部状态栏已显示进度）
    _suppressKbMsg = true
    // 处理过程中在输出内容区显示状态
    result.value = store.locales == 'zh' ? '正在处理知识库...' : 'Processing knowledge base...'

    const needSlice = !isSliced.value
    const needEmbed = !isEmbedded.value

    prepState.steps = [
        ...(needSlice ? [{ step: store.locales == 'zh' ? '切片' : 'Slice', status: 'pending' as const, detail: '' }] : []),
        ...(needEmbed ? [{ step: store.locales == 'zh' ? '向量化' : 'Embed', status: 'pending' as const, detail: '' }] : []),
    ]
    const sliceIdx = needSlice ? 0 : -1
    const embedIdx = needEmbed ? (needSlice ? 1 : 0) : -1

    try {
        // 步骤一：自动切片
        if (needSlice) {
            setPrepStep(sliceIdx, 'running', store.locales == 'zh' ? '正在读取文件并按策略切分...' : 'Reading files and slicing...')
            await sliceOnly(true, (detail) => setPrepStep(sliceIdx, 'running', detail))
            if (!isSliced.value) {
                setPrepStep(sliceIdx, 'error', store.locales == 'zh' ? '切片失败：没有可切片的文档' : 'Slicing failed: no documents to slice')
                result.value = store.locales == 'zh' ? '自动准备失败：没有可切片的文档' : 'Auto-prepare failed: no documents to slice'
                return false
            }
            setPrepStep(sliceIdx, 'done', store.locales == 'zh' ? `切片完成：共 ${blocks.value.length} 个切片` : `Sliced: ${blocks.value.length} blocks`)
        }

        // 步骤二：自动向量化（切片刚生成待向量化切片）
        if (needEmbed && !isEmbedded.value) {
            setPrepStep(embedIdx, 'running', store.locales == 'zh' ? '正在生成切片向量...' : 'Generating embeddings...')
            await embedBlocks((detail) => setPrepStep(embedIdx, 'running', detail))
            if (!isEmbedded.value) {
                setPrepStep(embedIdx, 'error', store.locales == 'zh' ? '向量化失败，请检查嵌入模型配置' : 'Embedding failed, check embed model config')
                result.value = store.locales == 'zh' ? '自动准备失败：向量化失败，请检查嵌入模型配置' : 'Auto-prepare failed: check embed model config'
                return false
            }
            setPrepStep(embedIdx, 'done', store.locales == 'zh' ? '向量化完成' : 'Embedding done')
        }

        return true
    } catch (e) {
        console.error('自动准备知识库失败:', e)
        const failMsg = store.locales == 'zh' ? `自动准备失败: ${getErrorMessage(e)}` : `Auto-prepare failed: ${getErrorMessage(e)}`
        kb_state.value = failMsg
        result.value = failMsg
        return false
    } finally {
        prepState.active = false
        _suppressKbMsg = false
    }
}

/**
 * 评测前置：确保切片向量就绪（供 testManager 调用）。
 * 精简模式（.kb 未保存向量数据）加载后内存切片没有 A_vector，dense_score 的所有原始分恒为 0，
 * 表现为「总分全为 0 但顺序看起来正常」；这里与问答路径一致地按当前嵌入模型懒补全。
 * 返回是否就绪（未就绪时评测分数不可用，调用方应中止并提示）。
 */
const ensureTestVectors = async (onProgress?: (detail: string) => void): Promise<boolean> => {
    if (blocks.value.length === 0) return false
    if (isEmbedded.value) return true
    const missing = blocks.value.filter((b: any) => !b.A_vector || b.A_vector.length === 0).length
    kb_state.value = store.locales === 'zh'
        ? `评测前补齐切片向量：${missing} 个切片未向量化，正在用「${effectiveEmbedModel()}」生成...`
        : `Preparing slice vectors: embedding ${missing} slices with "${effectiveEmbedModel()}"...`
    await embedBlocks((detail) => onProgress?.(detail))
    return isEmbedded.value
}

function splitByHeadings(content: string): string[] {
    if (!content) return [];
    
    const headingPatterns = [
        /^第[一二三四五六七八九十百千万\d]+章\s+/gm,
        /^第[一二三四五六七八九十百千万\d]+条\s+/gm,
        /^[一二三四五六七八九十]+、\s*/gm,
        /^\(\d+\)\s*/gm,
        /^\d+\.\s*/gm,
        /^[A-Z]\.\s*/gm,
        /^【[^】]+】\s*/gm,
        /^第[一二三四五六七八九十百千万\d]+节\s+/gm,
        /^[IVX]+\.\s*/gm,
    ];
    
    const lines = content.split(/\r?\n/);
    const sections: string[] = [];
    let currentSection: string[] = [];
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        
        const isHeading = headingPatterns.some(pattern => {
            const regex = new RegExp(pattern);
            return regex.test(line);
        });
        
        if (isHeading) {
            if (currentSection.length > 0) {
                sections.push(currentSection.join('\n'));
                currentSection = [];
            }
            currentSection.push(lines[i]);
        } else {
            currentSection.push(lines[i]);
        }
    }
    
    if (currentSection.length > 0) {
        sections.push(currentSection.join('\n'));
    }
    
    if (sections.length <= 1) {
        console.log('智能切分未识别到一级标题，回退到默认切分');
        return content.split(/(?:\r?\n){3,}/);
    }
    
    return sections;
}

// ==================== 切片增强：语义切分 / 大小上限 / 重叠 ====================

function hashContent(text: string): string {
    let hash = 5381
    for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) + hash) ^ text.charCodeAt(i)
        hash = hash & 0xffffffff
    }
    return (hash >>> 0).toString(36)
}

function splitSentences(text: string): string[] {
    return text.split(/(?<=[。！？!?；;])\s*/).filter(s => s.trim().length > 0)
}

function splitOversizedBlock(text: string, maxChars: number): string[] {
    // 统一使用结构感知重切：保护公式/代码块，标题跟随正文，避免切片把公式单独切出
    return splitLongSemanticBlock(text, maxChars)
}

function applyOverlapAndLimit(rawBlocks: string[], maxChars: number, overlapChars: number): { text: string; overlapText: string }[] {
    const splitBlocks: string[] = []
    for (const raw of rawBlocks) {
        if (raw.length <= maxChars) {
            splitBlocks.push(raw)
        } else {
            splitBlocks.push(...splitOversizedBlock(raw, maxChars))
        }
    }
    const result: { text: string; overlapText: string }[] = []
    for (let i = 0; i < splitBlocks.length; i++) {
        const text = splitBlocks[i]
        let overlapText = text
        if (overlapChars > 0 && i > 0) {
            overlapText = splitBlocks[i - 1].slice(-overlapChars) + '\n' + text
        }
        result.push({ text, overlapText })
    }
    return result
}

async function semanticSplitText(
    content: string,
    embedFn: (texts: string[]) => Promise<number[][]>,
    maxChars: number,
    threshold: number,
): Promise<string[]> {
    // 候选准备：标题只向后绑定正文，避免短标题被并入上一个切片（纯逻辑见 kbSemanticSlice）。
    const finalCandidates = prepareSemanticCandidates(content, maxChars)
    if (finalCandidates.length <= 1) return finalCandidates.filter(p => p.length > 0)

    // 嵌入候选段，计算相邻相似度找主题边界
    const vectors = await embedFn(finalCandidates)
    const sims: number[] = []
    for (let i = 0; i < vectors.length - 1; i++) {
        sims.push(cosineSimilarity(vectors[i], vectors[i + 1]))
    }
    const grouped = groupSemanticCandidates(finalCandidates, sims, threshold)
    // 粒度收敛：过短片段与相邻内容合并，避免公式/短段落被相似度切成碎片
    const minChars = Math.min(maxChars, Math.max(80, Math.min(600, Math.floor(maxChars * 0.12))))
    return mergeSemanticChunks(grouped, minChars, maxChars)
}

let previewContent = ref('') as any
const previewLoading = ref(false)
let previewSeq = 0

/** 把推理摘要写回文件 YAML frontmatter（新增/替换 摘要 字段），返回是否成功（用于文件摘要持久化） */
const syncFileSummaryToFrontmatter = async (filePath: string, summary: string): Promise<boolean> => {
    try {
        const content: string = await getPlatform().fs.readText(filePath)
        if (typeof content !== 'string') return false
        const clean = String(summary || '').replace(/\s+/g, ' ').trim()
        if (!clean) return false
        // YAML 双引号标量：转义反斜杠与双引号，保证多行/特殊字符安全
        const quoted = '"' + clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
        const fmMatch = content.match(/^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
        let newContent: string
        if (fmMatch) {
            const fmBody = fmMatch[1]
            const lineRe = /^(摘要|summary|abstract):\s*(.*)$/m
            const newBody = lineRe.test(fmBody)
                ? fmBody.replace(lineRe, `摘要: ${quoted}`)
                : fmBody + `\n摘要: ${quoted}`
            newContent = content.slice(0, fmMatch.index) + '---\n' + newBody + '\n---\n' + content.slice((fmMatch.index || 0) + fmMatch[0].length)
        } else {
            newContent = `---\n摘要: ${quoted}\n---\n\n` + content
        }
        const res = await getPlatform().fs.writeText(filePath, newContent)
        return !!(res && res.success)
    } catch (e) {
        console.error('回写文件摘要失败:', filePath, e)
        return false
    }
}

/** 当前选中文件的推理摘要（优先 fileIndex：summarize_file 推理生成；其次 fileSummaries：YAML frontmatter） */
const currentFileSummary = computed((): string => {
    // 依赖 fileIndex 版本号：批量生成摘要后即使 Map 原地写入也能即时刷新显示
    void fileIndexVersion.value
    const f = files.value[selectedFileIndex.value]
    if (!f) return ''
    const idx = fileIndex.value.get(f.path)
    if (idx?.content) return idx.content
    const fs = fileSummaries.value.get(f.path)
    if (fs?.content) return fs.content
    return ''
})

/** 文件行元信息：按路径汇总切片数与已向量化数 */
const fileSliceStats = computed<Record<string, { total: number; ready: number }>>(() => {
    const map: Record<string, { total: number; ready: number }> = {}
    for (const b of blocks.value as any[]) {
        const path = String(b?.filePath || '')
        if (!path) continue
        const item = map[path] || { total: 0, ready: 0 }
        item.total++
        if (Array.isArray(b?.A_vector) && b.A_vector.length) item.ready++
        map[path] = item
    }
    return map
})

const previewFile = async function(i: number) {
    selectedFileIndex.value = i
    const seq = ++previewSeq
    previewLoading.value = true
    try {
        const file = files.value[i]
        if (!file) return
        const ext = String(file.extension || '').toLowerCase()
        const keepRaw = isWordFile(file.extension) || ext !== '.md'

        if (isPdfFile(file?.extension)) {
            previewContent.value = ''
            return
        }

        // 正文已加载过（含空文件）→ 直接用缓存，不重复读盘
        if (file.contentLoaded && typeof file.content === 'string') {
            previewContent.value = keepRaw ? file.content : stripFrontmatter(file.content)
            return
        }

        const result: any = await getPlatform().fs.readText(file.path)
        if (seq !== previewSeq) return
        const raw = (typeof result === 'object' && result !== null)
            ? (result.success === false
                ? (result.content || `读取Word文档失败: ${result.error || '未知错误'}`)
                : (result.content || ''))
            : (result ?? '')
        file.content = raw
        file.contentLoaded = true
        previewContent.value = keepRaw ? raw : stripFrontmatter(raw)
        extractFileSummary(file)
    } catch (err) {
        if (seq !== previewSeq) return
        console.error('预览文件失败', err)
        previewContent.value = store.locales=='zh' ? '读取文件失败' : 'Failed to read file'
    } finally {
        if (seq === previewSeq) previewLoading.value = false
    }
}

/** Wiki 引用里的本地文件链接：切到文件视图并打开对应文件，而不是交给系统浏览器。 */
async function openWikiCitationFile(path: string): Promise<void> {
    const target = String(path || '').replace(/\\/g, '/')
    if (!target) return
    const key = kbFileKey(target)
    let idx = files.value.findIndex((f: any) => kbFileKey(f.path) === key)
    if (idx < 0) {
        const base = target.split('/').pop() || ''
        idx = files.value.findIndex((f: any) => String(f.label || '') === base)
    }
    if (idx < 0) {
        ElMessage.warning(store.locales === 'zh'
            ? `当前知识库中找不到该文件：${target.split('/').pop() || target}`
            : `File not found in the current knowledge base: ${target.split('/').pop() || target}`)
        return
    }
    viewMode.value = 'file'
    await nextTick()
    await previewFile(idx)
}

/** 保存文件面板里代码/文本文件的编辑内容。 */
async function saveEditableFileContent(file: any, content: string): Promise<void> {
    if (!file?.path) throw new Error(store.locales === 'zh' ? '文件路径为空' : 'Empty file path')
    const next = String(content ?? '')
    markKbSelfWrite(60000)
    const result: any = await getPlatform().fs.writeText(file.path, next)
    if (!result?.success) throw new Error(result?.error || (store.locales === 'zh' ? '写入文件失败' : 'Failed to write file'))
    file.content = next
    file.contentLoaded = true
    file.size = new Blob([next]).size
    file.mtime = Date.now()
    previewContent.value = next
    try { await refreshFileListPreservingState({ selectPath: file.path }) } catch { /* 元数据刷新失败不影响保存 */ }
    markKbSelfWrite(1500)
    ElMessage.success(store.locales === 'zh' ? '文件已保存' : 'File saved')
}

// ====================== PDF/Word → Markdown 规范化 ======================
// 规范化状态：统计当前打开文件夹中缺少同名 .md 文档的 PDF/Word 文件
const normalizeState = ref({
    total: 0,            // PDF/Word 文件总数
    missing: 0,          // 缺少同名 .md 文档的文件数
    converting: false,   // 是否正在转换
    convertingText: ''   // 转换进度文本
})
const normalizeTargets = ref<any[]>([])
/** 文件管理：每个路径的来源/转换指纹、转换冲突与备份；随 .kb config.fileRegistry 保存。 */
const fileRegistry = ref<KbFileRegistry>({})
/** 本次会话的导入/转换处理队列（仅显示最近几十条，不持久化）。 */
const fileJobs = ref<KbFileJob[]>([])
let fileJobSeq = 0
/** 正在等待确认的转换稿差异；不写盘，确认后才覆盖/保留。 */
const conversionReview = ref<{
  targetPath: string
  sourcePath: string
  oldContent: string
  newContent: string
  sourceHash: string
  mode: 'conflict' | 'outdated' | 'initial'
  stats: ReturnType<typeof textDiffStats>
} | null>(null)
/** 批量检查转换稿时，等待用户依次确认的差异预览队列。 */
const pendingConversionReviews = ref<any[]>([])
/** 知识库目录实时监听状态（供文件页显示）。 */
const fileWatchState = reactive({
    supported: hasCapability('fs.watch'),
    active: false,
    lastEventAt: 0,
    lastEventFile: '',
})
const KB_FILE_WATCH_OWNER = 'knowledge-base'
let disposeKbFileWatch: (() => void) | null = null
let kbFileWatchAcquired = false
let kbWatchRefreshTimer: ReturnType<typeof setTimeout> | null = null
let kbSelfWriteUntil = 0
let kbImportInProgress = false
let fileRenameInProgress = false

function markKbSelfWrite(ms = 1500) {
    kbSelfWriteUntil = Math.max(kbSelfWriteUntil, Date.now() + ms)
}

/** 向单个文件的历史时间线追加事件（最新在前，限长 80 条，随 .kb 保存）。 */
function recordFileHistory(
    path: string,
    type: KbFileHistoryType,
    message: string,
    extra: Partial<Omit<KbFileHistoryEvent, 'id' | 'type' | 'message'>> = {},
) {
    const key = kbFileKey(path)
    if (!key) return
    const rec = fileRegistry.value[key] || {}
    const event = makeKbHistoryEvent(type, message, extra)
    fileRegistry.value = {
        ...fileRegistry.value,
        [key]: { ...rec, history: appendKbFileHistory(rec, event), updatedAt: Date.now() },
    }
}

let fileRevisionSeq = 0
/** 为文档保存一份内容快照，供差异预览与回滚。 */
function recordFileRevision(path: string, content: string, reason: string, sourcePath?: string): void {
    const key = kbFileKey(path)
    if (!key || typeof content !== 'string') return
    const rec = fileRegistry.value[key] || {}
    const at = Date.now()
    const revision: KbFileRevision = {
        id: `rev-${at.toString(36)}-${++fileRevisionSeq}`,
        at,
        content,
        hash: kbTextHash(content),
        reason,
        ...(sourcePath ? { sourcePath } : {}),
        size: content.length,
    }
    fileRegistry.value = {
        ...fileRegistry.value,
        [key]: { ...rec, revisions: appendKbFileRevision(rec, revision), updatedAt: at },
    }
}

async function rollbackFileRevision(revision: KbFileRevision, file: any): Promise<void> {
    const zh = store.locales === 'zh'
    if (!file?.path || !revision) return
    try {
        await ElMessageBox.confirm(
            zh
                ? `把「${kbFileBaseName(file.path)}」恢复到 ${new Date(revision.at).toLocaleString()} 的快照？当前内容会先备份为新的快照。`
                : `Restore "${kbFileBaseName(file.path)}" to the snapshot from ${new Date(revision.at).toLocaleString()}? Current content will be backed up first.`,
            zh ? '恢复历史版本' : 'Restore revision',
            { confirmButtonText: zh ? '恢复' : 'Restore', cancelButtonText: zh ? '取消' : 'Cancel', type: 'warning' },
        )
    } catch { return }
    try {
        markKbSelfWrite(60000)
        const currentRaw: any = await getPlatform().fs.readText(file.path)
        const currentText = typeof currentRaw === 'string' ? currentRaw : (currentRaw?.content || '')
        if (currentText && !currentText.startsWith('Error reading file')) {
            recordFileRevision(file.path, currentText, zh ? '回滚前备份' : 'Backup before restore')
        }
        const result = await getPlatform().fs.writeText(file.path, revision.content)
        if (!result?.success) throw new Error(result?.error || (zh ? '写入文件失败' : 'Write failed'))
        recordFileRevision(file.path, revision.content, zh ? '回滚到历史版本' : 'Restored historical revision', revision.sourcePath)
        recordFileHistory(file.path, 'revision-restored', zh
            ? `回滚到 ${new Date(revision.at).toLocaleString()} 的版本`
            : `Restored revision from ${new Date(revision.at).toLocaleString()}`, {
            size: revision.content.length, hash: revision.hash || kbTextHash(revision.content),
        })
        const f: any = (files.value as any[]).find((x: any) => kbFileKey(x.path) === kbFileKey(file.path))
        if (f) {
            f.content = revision.content
            f.contentLoaded = true
            f.size = revision.content.length
            f.mtime = Date.now()
        }
        fileSummaries.value.delete(file.path)
        fileIndex.value.delete(file.path)
        scanSummaryStatus()
        await detectFileChanges()
        await refreshFileListPreservingState({ selectPath: file.path })
        markKbSelfWrite(1500)
        ElMessage.success(zh ? '已恢复历史版本；请在「处理」面板运行「处理知识库」刷新切片与摘要' : 'Revision restored; run Process knowledge base from the Processing panel to refresh slices and summaries')
    } catch (e: any) {
        markKbSelfWrite(0)
        ElMessage.error((zh ? '恢复失败：' : 'Restore failed: ') + String(e?.message || e))
    }
}

function enqueueConversionReview(rv: NonNullable<typeof conversionReview.value>) {
    if (!conversionReview.value) conversionReview.value = rv
    else pendingConversionReviews.value.push(rv)
}

function showNextConversionReview() {
    conversionReview.value = pendingConversionReviews.value.shift() || null
}

function dismissConversionReview() {
    conversionReview.value = null
    showNextConversionReview()
}

// ---- 悬浮提示（跟随鼠标） ----
const tooltipVisible = ref(false)
const tooltipPos = ref({ x: 0, y: 0 })
const tooltipData = ref<any>(null)
let tipSize = { w: 0, h: 0 }

/** 鼠标悬浮时显示提示（首次显示时测量尺寸以决定防溢出方向） */
const showTooltip = (e: MouseEvent, data: any) => {
    tooltipData.value = data
    if (!tooltipVisible.value) {
        tooltipVisible.value = true
        nextTick(() => {
            const el = document.querySelector('.tree-tooltip') as HTMLElement | null
            if (el) tipSize = { w: el.offsetWidth, h: el.offsetHeight }
        })
    }
    // 跟随鼠标（与鼠标位置对齐，无偏移），超出视口时翻转方向
    let x = e.clientX
    let y = e.clientY
    if (tipSize.w && x + tipSize.w > window.innerWidth - 4) x = e.clientX - tipSize.w
    if (tipSize.h && y + tipSize.h > window.innerHeight - 4) y = e.clientY - tipSize.h
    tooltipPos.value = { x: Math.max(4, x), y: Math.max(4, y) }
}

// 提示内容变化时（如不同长度文件名）重新测量尺寸，确保防溢出方向正确
watch(tooltipData, () => {
    if (tooltipVisible.value && tooltipData.value) {
        nextTick(() => {
            const el = document.querySelector('.tree-tooltip') as HTMLElement | null
            if (el) tipSize = { w: el.offsetWidth, h: el.offsetHeight }
        })
    }
})

/** 隐藏提示 */
const hideTooltip = () => {
    tooltipVisible.value = false
    tooltipData.value = null
}

// 扫描当前文件夹中 PDF/Word/图片 文件的规范化状态
function scanNormalizeStatus() {
    // 需规范化判断的文件类型：PDF / Word / 图片 / 音频
    const docFiles: any[] = files.value.filter((f: any) =>
        isPdfFile(f.extension) || isWordFile(f.extension) || isImageFile(f.extension) || isAudioFile(f.extension)
    )
    // 可自动转换的目标：PDF / Word / 图片 / 音频（视频仍先保留原文件）
    const targetable = files.value.filter((f: any) =>
        isPdfFile(f.extension) || isWordFile(f.extension) || isImageFile(f.extension) || isAudioFile(f.extension)
    )
    normalizeTargets.value = targetable.filter((f: any) => !hasCorrespondingMd(f, files.value))
    normalizeState.value = {
        total: docFiles.length,
        missing: docFiles.filter((f: any) => !hasCorrespondingMd(f, files.value)).length,
        converting: false,
        convertingText: ''
    }
}

// 提取 PDF 文本（参考 PdfViewer.vue：readFileBase64 + pdfjs-dist 读取每一页文本）
async function extractPdfText(filePath: string): Promise<string> {
    const result = await getPlatform().fs.readDataUrl(filePath)
    if (typeof result !== 'string' || !result.startsWith('data:')) {
        throw new Error(typeof result === 'string' ? result : '读取PDF文件失败')
    }

    const base64 = result.split(',')[1]
    const binaryStr = atob(base64)
    const bytes = new Uint8Array(binaryStr.length)
    for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i)
    }

    const loadingTask = getDocument({ data: bytes, ...PDFJS_RUNTIME_OPTIONS })
    const pdf = await loadingTask.promise
    const pageCount = pdf.numPages
    let text = ''
    for (let i = 1; i <= pageCount; i++) {
        const page = await pdf.getPage(i)
        const content = await page.getTextContent()
        const strings = (content.items as any[]).map((item: any) => item.str)
        text += strings.join(' ') + '\n\n'
    }
    try { pdf.destroy() } catch {}
    return text.trim()
}

function updateFileJob(id: string, patch: Partial<KbFileJob>) {
    const idx = fileJobs.value.findIndex((j) => j.id === id)
    if (idx >= 0) fileJobs.value[idx] = { ...fileJobs.value[idx], ...patch }
}

function startFileJob(kind: KbFileJob['kind'], name: string, sourcePath: string, targetPath = ''): KbFileJob {
    const job: KbFileJob = {
        id: `filejob-${Date.now().toString(36)}-${++fileJobSeq}`, kind, name, status: 'queued',
        message: store.locales === 'zh' ? '排队中' : 'Queued', sourcePath, targetPath, at: Date.now(),
    }
    fileJobs.value.unshift(job)
    if (fileJobs.value.length > 60) fileJobs.value.length = 60
    return job
}

function patchFileRegistry(path: string, patch: Partial<KbFileRecord>) {
    const key = kbFileKey(path)
    if (!key) return
    fileRegistry.value = {
        ...fileRegistry.value,
        [key]: { ...(fileRegistry.value[key] || {}), ...patch, updatedAt: Date.now() },
    }
}

async function readFileBytesHash(path: string): Promise<string> {
    try {
        const bytes = await getPlatform().fs.readBinary(path)
        return bytes ? kbBytesHash(bytes) : ''
    } catch { return '' }
}

function audioMimeOf(pathOrExt: string): string {
    const ext = String(pathOrExt || '').toLowerCase().split('.').pop() || ''
    const map: Record<string, string> = {
        mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac',
        ogg: 'audio/ogg', wma: 'audio/x-ms-wma', m4a: 'audio/mp4', opus: 'audio/ogg', amr: 'audio/amr',
    }
    return map[ext] || 'application/octet-stream'
}

async function resolveVisionModel(): Promise<{ provider: string; model: string; config: any }> {
    const provider = String(loadOcrSourcePref() || store.AIconfig?.llm?.type || 'ollama')
    let model = String(loadOcrModelPref(provider) || '')
    if (!model) {
        const result: any = await store.testLlmSource(provider, false)
        const models: string[] = Array.isArray(result?.models) ? result.models : []
        const ranked = rankOcrModels(models, provider)
        model = ranked[0] || ''
    }
    if (!model) {
        throw new Error(store.locales === 'zh'
            ? '没有可用的视觉模型：请先在「设置 → 工具 → 抓取/PDF OCR」选择视觉模型'
            : 'No vision model is configured. Select one in PDF OCR settings first.')
    }
    return { provider, model, config: llmConfigByKey(store.AIconfig?.llm, provider) || {} }
}

/** 图片 → OCR/VLM Markdown（与 PDF/Word 共用同一套转换稿保护与历史记录）。 */
async function extractImageMarkdown(target: any): Promise<string> {
    const { provider, model, config } = await resolveVisionModel()
    const dataUrl = await getPlatform().fs.readDataUrl(target.path)
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
        throw new Error(typeof dataUrl === 'string' ? dataUrl : (store.locales === 'zh' ? '读取图片失败' : 'Failed to read image'))
    }
    const imageBase64 = await prepareOcrImage(dataUrl, OCR_MAX_IMAGE_SIDE, 0.9)
    const text = await ocrImage({
        provider,
        config,
        model,
        imageBase64,
        zh: store.locales === 'zh',
        prompt: store.locales === 'zh'
            ? '请把图片转成可检索的知识文本：完整识别文字，保留标题、表格、公式与列表的 Markdown 结构；对图表、流程图和照片补充简洁说明。看不清的内容不要编造。'
            : 'Turn this image into searchable knowledge: transcribe all text, preserve headings, tables, formulas and lists in Markdown, and briefly describe charts, diagrams and photos. Do not invent unreadable content.',
    })
    if (!text.trim()) throw new Error(store.locales === 'zh' ? '图片未识别出文字或说明' : 'No text or description was recognized from the image')
    const title = kbFileStem(target.path)
    return [
        `# ${title}`,
        '',
        `> ${store.locales === 'zh' ? '由图片 OCR/VLM 自动生成' : 'Generated from image by OCR/VLM'} · ${target.label || ''}`,
        '',
        text.trim(),
        '',
    ].join('\n')
}

/** 音频 → ASR Markdown（使用设置里的语音识别引擎）。 */
async function extractAudioMarkdown(target: any): Promise<string> {
    const bytes = await getPlatform().fs.readBinary(target.path)
    if (!bytes || !bytes.length) throw new Error(store.locales === 'zh' ? '读取音频失败' : 'Failed to read audio')
    const config: any = store.AIconfig?.asr
    if (!config) throw new Error(store.locales === 'zh' ? '尚未配置语音识别' : 'Speech recognition is not configured')
    const blob = new Blob([bytes as unknown as BlobPart], { type: audioMimeOf(target.path) })
    const text = await transcribeAudioBlob(blob, config, {
        maxSeconds: 7200,
        chunkSeconds: 30,
        language: String(config.language || 'zh').split('-')[0],
    })
    if (!text.trim()) throw new Error(store.locales === 'zh' ? '音频未识别出文字' : 'No speech was recognized in the audio')
    const title = kbFileStem(target.path)
    return [
        `# ${title}`,
        '',
        `> ${store.locales === 'zh' ? '由音频 ASR 自动转写，请校对人名与专有名词' : 'Transcribed automatically by ASR; verify names and terminology'} · ${target.label || ''}`,
        '',
        text.trim(),
        '',
    ].join('\n')
}

/** 把一个 PDF/Word/图片/音频 转成 Markdown 文本（只生成内容，不写盘）。 */
async function renderConvertibleMarkdown(target: any): Promise<string> {
    let markdown = ''
    if (isPdfFile(target.extension)) {
        markdown = await extractPdfText(target.path)
    } else if (isImageFile(target.extension)) {
        markdown = await extractImageMarkdown(target)
    } else if (isAudioFile(target.extension)) {
        markdown = await extractAudioMarkdown(target)
    } else {
        const result: any = await getPlatform().fs.readText(target.path)
        markdown = (typeof result === 'object' && result !== null) ? (result.content || '') : (result ?? '')
    }
    if (typeof markdown !== 'string' || /^Error reading file/.test(markdown) || /^不支持的文件格式/.test(markdown)) {
        throw new Error(markdown || 'unsupported file')
    }
    return markdown
}

// 转换缺失的 PDF/Word 文件为同名 .md 文档（PDF 参考 PdfViewer.vue，Word 参考主进程 readFile）
async function normalizeFiles(targetsOverride?: any[]) {
    if (normalizeState.value.converting) return
    const targets = Array.isArray(targetsOverride) && targetsOverride.length ? targetsOverride : normalizeTargets.value
    if (targets.length === 0) {
        ElMessage.info(store.locales == 'zh' ? '所有可规范化文件均已生成 Markdown' : 'All convertible files are already normalized')
        return
    }

    normalizeState.value.converting = true
    markKbSelfWrite(60000)
    const successList: any[] = []
    const generatedContent = new Map<string, string>()
    let failed = 0
    const total = targets.length
    for (let i = 0; i < total; i++) {
        const target = targets[i]
        normalizeState.value.convertingText = `(${i + 1}/${total}) ${target.label}`
        const mdPath = mdPathOf(target.path)
        const job = startFileJob('convert', target.label || kbFileBaseName(target.path), target.path, mdPath)
        updateFileJob(job.id, { status: 'running', message: store.locales === 'zh' ? '正在转换为 Markdown（PDF/Word / OCR / ASR）…' : 'Converting to Markdown (PDF/Word / OCR / ASR)…' })
        try {
            const markdown = await renderConvertibleMarkdown(target)
            const sourceHash = await readFileBytesHash(target.path)
            const writeResult = await getPlatform().fs.writeText(mdPath, markdown)
            if (writeResult && writeResult.success) {
                successList.push(target)
                generatedContent.set(target.path, markdown)
                const now = Date.now()
                recordFileRevision(mdPath, markdown, store.locales === 'zh' ? '生成转换稿' : 'Generated converted note', target.path)
                patchFileRegistry(mdPath, {
                    role: 'converted', derivedFrom: target.path, sourceHash,
                    sourceSize: Number(target.size) || 0, sourceMtime: Number(target.mtime) || 0,
                    generatedHash: kbTextHash(markdown), generatedAt: now, conversionStatus: 'current',
                })
                patchFileRegistry(target.path, { role: 'original', sourceHash, lastError: '' })
                recordFileHistory(mdPath, 'converted', store.locales === 'zh' ? '由原始文档生成 Markdown 转换稿' : 'Converted from source document', {
                    fromPath: target.path, toPath: mdPath, size: markdown.length, hash: sourceHash,
                })
                recordFileHistory(target.path, 'converted', store.locales === 'zh' ? '已生成同名 Markdown 转换稿' : 'Generated matching Markdown note', {
                    fromPath: target.path, toPath: mdPath, size: markdown.length, hash: sourceHash,
                })
                updateFileJob(job.id, { status: 'success', endedAt: now, message: store.locales === 'zh' ? '已生成同名 Markdown' : 'Markdown generated', targetPath: mdPath })
            } else {
                throw new Error(writeResult?.error || '写入 Markdown 失败')
            }
        } catch (e: any) {
            console.error('规范化失败', target.path, e)
            failed++
            const message = String(e?.message || e || (store.locales === 'zh' ? '转换失败' : 'Conversion failed'))
            patchFileRegistry(target.path, { lastError: message })
            recordFileHistory(target.path, 'error', store.locales === 'zh' ? '转换为 Markdown 失败' : 'Markdown conversion failed', { detail: message })
            updateFileJob(job.id, { status: 'failed', endedAt: Date.now(), message, retryable: true })
        }
    }

    // 将新生成的 .md 文件加入文件列表（名称一致，仅扩展名不同）
    for (const t of successList) {
        const mdPath = mdPathOf(t.path)
        const label = mdPath.split(/[\\/]/).pop() || mdPath
        if (!files.value.some((f: any) => kbFileKey(f.path) === kbFileKey(mdPath))) {
            const markdown = generatedContent.get(t.path) || ''
            files.value.push({
                label, path: mdPath, extension: '.md', size: markdown.length, mtime: Date.now(),
                content: markdown, contentLoaded: true, attributes: {}
            })
            const docName = label.lastIndexOf('.') > 0 ? label.substring(0, label.lastIndexOf('.')) : label
            documents.value.push({ name: docName })
        }
    }

    if (successList.length) {
        // 用磁盘实际 size/mtime 回填，避免监听刷新把本次转换误记为“外部修改”
        try { await refreshFileListPreservingState() } catch { /* 刷新失败不影响转换结果 */ }
    }
    scanNormalizeStatus()
    // 规范化会新增 .md 文档（尚无摘要），同步刷新摘要提示状态
    scanSummaryStatus()
    markKbSelfWrite(1500)
    kb_state.value = store.locales == 'zh'
        ? `规范化完成：成功 ${successList.length} 个，失败 ${failed} 个`
        : `Normalization done: ${successList.length} succeeded, ${failed} failed`
}

// ====================== 文件管理：刷新、导入队列、转换稿保护、缺失重连 ======================
/** 在不破坏已加载的切片/问题/向量基础上刷新工作区文件元数据（导入文件后使用）。 */
async function refreshFileListPreservingState(opts: {
    selectPath?: string
    reloadSelected?: boolean
    recordExternalChanges?: boolean
} = {}) {
    if (!store.root) return
    const result = await getPlatform().fs.listTreeWithRelations(store.root, 3)
    if (!result?.fileList) return
    const oldByKey = new Map<string, any>((files.value || []).map((f: any) => [kbFileKey(f.path), f]))
    const currentSelectedPath = selectedFileIndex.value >= 0 ? files.value[selectedFileIndex.value]?.path : ''
    const selectedKey = kbFileKey(opts.selectPath || currentSelectedPath)
    const previousDoc = documentName.value
    const nextFiles: any[] = []
    const nextKeys = new Set<string>()
    let selectedDirty = false
    const zh = store.locales === 'zh'
    for (const f of result.fileList.filter((x: any) => x.type === 'file' && !isKbSidecarFile(x.path))) {
        const key = kbFileKey(f.path)
        nextKeys.add(key)
        const old = oldByKey.get(key)
        if (old) {
            const changed = Number(old.size || 0) !== Number(f.size || 0) || Number(old.mtime || 0) !== Number(f.mtime || 0)
            if (changed) {
                const oldExt = String(old.extension || '').toLowerCase()
                // Markdown/Word 预览内容失效，下次选中时重新读盘
                if (oldExt === '.md' || isWordFile(oldExt)) { old.contentLoaded = false; old.content = '' }
                if (key === selectedKey) selectedDirty = true
                if (opts.recordExternalChanges) {
                    recordFileHistory(f.path, 'external-modified', zh ? '文件在知识库外被修改' : 'File modified outside the knowledge base', {
                        size: Number(f.size || 0), mtime: Number(f.mtime || 0),
                    })
                    if (oldExt === '.md') {
                        void getPlatform().fs.readText(f.path).then((content: any) => {
                            if (typeof content === 'string' && content && !content.startsWith('Error reading file')) {
                                recordFileRevision(f.path, content, zh ? '外部修改' : 'External edit')
                            }
                        }).catch(() => { /* 读取失败不阻断刷新 */ })
                    }
                }
            }
            old.label = f.label || old.label
            old.size = f.size ?? old.size
            old.mtime = f.mtime ?? old.mtime
            if (f.attributes) old.attributes = f.attributes
            nextFiles.push(old)
            continue
        }
        const ext = (f.extension || '').toLowerCase()
        const nf: any = { label: f.label, path: f.path, extension: f.extension, size: f.size || 0, mtime: f.mtime || 0, content: '', contentLoaded: false, attributes: f.attributes || {} }
        if (isPdfFile(ext)) { nf.content = store.locales == 'zh' ? '[PDF文件 - 使用预览功能查看]' : '[PDF file - use the preview panel]'; nf.contentLoaded = true }
        else if (isImageFile(ext)) { nf.content = store.locales == 'zh' ? '[图片文件 - 运行「规范化」生成 OCR/VLM 识别稿]' : '[Image file - run Normalize to generate an OCR/VLM note]'; nf.contentLoaded = true }
        else if (isMediaFile(ext)) {
            nf.content = isAudioFile(ext)
                ? (store.locales == 'zh' ? '[音频文件 - 运行「规范化」生成 ASR 转写稿]' : '[Audio file - run Normalize to generate an ASR transcript]')
                : (store.locales == 'zh' ? '[视频文件 - 暂不直接切片，请先转为音频后规范化]' : '[Video file - not sliced directly; convert to audio before normalizing]')
            nf.contentLoaded = true
        }
        else if (ext === '.md') extractFileSummary(nf)
        if (opts.recordExternalChanges) {
            recordFileHistory(f.path, 'discovered', zh ? '目录监听发现新文件' : 'New file discovered by folder watch', {
                size: Number(f.size || 0), mtime: Number(f.mtime || 0),
            })
        }
        nextFiles.push(nf)
    }
    if (opts.recordExternalChanges) {
        for (const [key, old] of oldByKey) {
            if (!nextKeys.has(key)) recordFileHistory(old.path, 'missing', zh ? '文件已从工作区移除或丢失' : 'File removed from or missing in the workspace')
        }
    }
    files.value = nextFiles
    const names: string[] = []
    for (const f of nextFiles) {
        if ((f.extension || '').toLowerCase() !== '.md') continue
        const name = kbFileStem(f.path)
        if (name && !names.includes(name)) names.push(name)
    }
    documents.value = [{ name: '全部' }, ...names.map((name) => ({ name }))]
    documentName.value = names.includes(previousDoc) ? previousDoc : '全部'
    const idx = nextFiles.findIndex((f: any) => kbFileKey(f.path) === selectedKey)
    if (idx >= 0) {
        selectedFileIndex.value = idx
        if (opts.reloadSelected || selectedDirty) await previewFile(idx)
    }
    else if (nextFiles.length) { selectedFileIndex.value = 0; await previewFile(0) }
    else selectedFileIndex.value = -1
    scanNormalizeStatus()
    scanSummaryStatus()
    scheduleFileViewChangeCheck()
}

// ====================== 文件管理：实时监听 / 批量处理 / 重命名与链接修复 ======================
/** 知识库目录监听：与文件树面板共享根目录并集，不抢占对方的 watcher。 */
async function startKbFileWatcher() {
    if (!fileWatchState.supported) { fileWatchState.active = false; return }
    if (!disposeKbFileWatch) disposeKbFileWatch = onFileSystemChanged(onKbFileSystemChanged)
    if (!store.root) {
        if (kbFileWatchAcquired) { releaseFileWatchFor(KB_FILE_WATCH_OWNER); kbFileWatchAcquired = false }
        fileWatchState.active = false
        return
    }
    try {
        await acquireFileWatchFor(KB_FILE_WATCH_OWNER, [store.root])
        kbFileWatchAcquired = true
        fileWatchState.active = true
    } catch (e) {
        console.warn('[知识库] 目录监听启动失败:', e)
        fileWatchState.active = false
    }
}

function stopKbFileWatcher() {
    if (kbWatchRefreshTimer) { clearTimeout(kbWatchRefreshTimer); kbWatchRefreshTimer = null }
    if (disposeKbFileWatch) { disposeKbFileWatch(); disposeKbFileWatch = null }
    if (kbFileWatchAcquired) { releaseFileWatchFor(KB_FILE_WATCH_OWNER); kbFileWatchAcquired = false }
    fileWatchState.active = false
}

function onKbFileSystemChanged(payload: any) {
    if (!store.root || !fileWatchState.supported) return
    const folders = [payload?.folder, payload?.dir, ...(Array.isArray(payload?.dirs) ? payload.dirs : [])]
        .filter((p: any) => typeof p === 'string' && p)
    // 只处理当前知识库根目录（或其子目录）的事件；共享 watcher 可能同时监听其它根目录
    if (folders.length && !folders.some((p: string) => kbPathInsideRoot(store.root, p))) return
    if (!folders.length && !payload?.file) return
    if (Date.now() < kbSelfWriteUntil) return
    fileWatchState.lastEventAt = Date.now()
    fileWatchState.lastEventFile = String(payload?.file || '')
    scheduleKbWatchRefresh()
}

function scheduleKbWatchRefresh(delay = 650) {
    if (kbWatchRefreshTimer) clearTimeout(kbWatchRefreshTimer)
    kbWatchRefreshTimer = setTimeout(async () => {
        kbWatchRefreshTimer = null
        if (!store.root) return
        if (normalizeState.value.converting || fileRenameInProgress || kbImportInProgress) {
            scheduleKbWatchRefresh(800)
            return
        }
        if (Date.now() < kbSelfWriteUntil) { scheduleKbWatchRefresh(700); return }
        try {
            await refreshFileListPreservingState({
                recordExternalChanges: true,
                reloadSelected: viewMode.value === 'file',
            })
        } catch (e) { console.warn('[知识库] 实时刷新文件列表失败:', e) }
    }, delay)
}

watch(() => store.root, () => {
    if (kbFileWatchAcquired || disposeKbFileWatch) void startKbFileWatcher()
})

function findConvertedSourceFor(mdFile: any): any | null {
    if (!mdFile || String(mdFile.extension || '').toLowerCase() !== '.md') return null
    const mdPath = String(mdFile.path || '')
    const rec = fileRegistry.value[kbFileKey(mdPath)] || {}
    const stem = kbFileStem(mdPath).toLowerCase()
    const dir = mdPath.replace(/\\/g, '/').replace(/\/[^/]*$/, '').toLowerCase()
    return (files.value as any[]).find((f: any) => {
        if (!(isPdfFile(f.extension) || isWordFile(f.extension))) return false
        const fp = String(f.path || '').replace(/\\/g, '/')
        return (rec.derivedFrom && kbFileKey(fp) === kbFileKey(rec.derivedFrom))
            || (fp.replace(/\/[^/]*$/, '').toLowerCase() === dir && kbFileStem(fp).toLowerCase() === stem)
    }) || null
}

/** 批量转换所选 PDF/Word（只处理缺同名 md 的源文件，避免覆盖已有笔记）。 */
async function batchConvertSelectedFiles(paths: string[]) {
    const zh = store.locales === 'zh'
    const chosen = new Set((paths || []).map(kbFileKey))
    const convertible = (files.value as any[]).filter((f: any) =>
        chosen.has(kbFileKey(f.path)) && (isPdfFile(f.extension) || isWordFile(f.extension)))
    if (!convertible.length) {
        ElMessage.info(zh ? '所选文件中没有 PDF/Word 原始文档' : 'No PDF/Word sources selected')
        return
    }
    const targets = convertible.filter((f: any) => !hasCorrespondingMd(f, files.value))
    const skipped = convertible.length - targets.length
    if (!targets.length) {
        ElMessage.info(zh ? '所选原始文档都已有同名 Markdown；如需更新请勾选转换稿后批量检查' : 'All selected sources already have Markdown notes; select the converted notes to check for updates')
        return
    }
    await normalizeFiles(targets)
    if (skipped) ElMessage.info(zh ? `已跳过 ${skipped} 个已有转换稿的源文件，避免覆盖笔记` : `Skipped ${skipped} source(s) that already have notes to avoid overwriting them`)
}

/** 批量检查所选转换稿：依次检查，发现差异放入统一的确认队列。 */
async function batchCheckConvertedFiles(paths: string[]) {
    const zh = store.locales === 'zh'
    const chosen = new Set((paths || []).map(kbFileKey))
    const targets = (files.value as any[]).filter((f: any) =>
        chosen.has(kbFileKey(f.path)) && String(f.extension || '').toLowerCase() === '.md' && !!findConvertedSourceFor(f))
    if (!targets.length) {
        ElMessage.info(zh ? '所选文件中没有可检查的转换稿' : 'No converted notes selected to check')
        return
    }
    let current = 0, review = 0, failed = 0, busy = 0
    for (const f of targets) {
        const r = await checkConvertedSource(f.path, { silent: true })
        if (r === 'current') current++
        else if (r === 'review') review++
        else if (r === 'failed') failed++
        else if (r === 'busy') busy++
    }
    const parts: string[] = []
    if (current) parts.push(zh ? `${current} 个已最新` : `${current} current`)
    if (review) parts.push(zh ? `${review} 个待确认` : `${review} awaiting review`)
    if (failed) parts.push(zh ? `${failed} 个失败` : `${failed} failed`)
    if (busy) parts.push(zh ? `${busy} 个因转换进行中跳过` : `${busy} skipped while converting`)
    const msg = (zh ? '批量检查完成：' : 'Batch check: ') + (parts.join(zh ? '，' : ', ') || (zh ? '没有结果' : 'no results'))
    if (failed) ElMessage.warning(msg)
    else ElMessage.success(msg)
}

function rekeyFileMap(map: Map<string, any>, mappings: KbPathMapping[]): number {
    const byOld = new Map(mappings.map((m) => [kbFileKey(m.oldPath), m.newPath]))
    let moved = 0
    for (const [k, v] of Array.from(map.entries())) {
        const next = byOld.get(kbFileKey(k))
        if (!next) continue
        map.delete(k)
        map.set(next, v)
        moved++
    }
    return moved
}

/** 重命名/重新定位后：同步切片、问题、实体、关系、摘要、清单与文件记录的路径引用。 */
function migrateKbFileReferences(mappings: KbPathMapping[]): number {
    if (!mappings.length) return 0
    let refs = 0
    refs += replaceKbPathStringsDeep(blocks.value, mappings)
    refs += replaceKbPathStringsDeep(questionBank.value, mappings)
    refs += replaceKbPathStringsDeep(communityReports.value, mappings)
    refs += replaceKbPathStringsDeep(testCases.value, mappings)
    for (const e of globalEntities.value.values()) refs += replaceKbPathStringsDeep(e, mappings)
    for (const r of globalRelations.value.values()) refs += replaceKbPathStringsDeep(r, mappings)
    refs += rekeyFileMap(fileSummaries.value as Map<string, any>, mappings)
    refs += rekeyFileMap(fileIndex.value as Map<string, any>, mappings)

    const manifest = buildManifest.value || {}
    const byOld = new Map(mappings.map((m) => [kbFileKey(m.oldPath), m.newPath]))
    for (const key of Object.keys(manifest)) {
        const next = byOld.get(kbFileKey(key))
        if (!next) continue
        manifest[next] = manifest[key]
        delete manifest[key]
        refs++
    }
    buildManifest.value = manifest

    const nextReg: KbFileRegistry = { ...fileRegistry.value }
    for (const m of mappings) {
        const ok = kbFileKey(m.oldPath)
        const nk = kbFileKey(m.newPath)
        if (!nextReg[ok]) continue
        nextReg[nk] = { ...nextReg[ok], updatedAt: Date.now() }
        delete nextReg[ok]
        refs++
    }
    for (const key of Object.keys(nextReg)) {
        const rec = nextReg[key]
        if (!rec?.derivedFrom) continue
        const next = byOld.get(kbFileKey(rec.derivedFrom))
        if (next) { nextReg[key] = { ...rec, derivedFrom: next, updatedAt: Date.now() }; refs++ }
    }
    fileRegistry.value = nextReg
    return refs
}

/** 重命名后改写知识库内所有 Markdown/Wiki 内部链接，并更新清单哈希避免误报修改。 */
async function repairKbMarkdownLinksAfterRename(mappings: KbPathMapping[], zh: boolean): Promise<{ files: number; links: number; failed: number }> {
    let changedFiles = 0
    let totalLinks = 0
    let failed = 0
    if (!store.root) return { files: 0, links: 0, failed: 0 }
    const mdFiles = (files.value as any[]).filter((f: any) =>
        String(f.extension || '').toLowerCase() === '.md' && !isKbSidecarFile(f.path))
    for (const f of mdFiles) {
        markKbSelfWrite(1800)
        try {
            const raw: any = await getPlatform().fs.readText(f.path)
            const content = typeof raw === 'object' && raw !== null ? String(raw.content || '') : String(raw ?? '')
            if (!content || /^Error reading file/.test(content)) continue
            const res = rewriteKbMarkdownLinks(content, mappings, store.root, f.path)
            if (res.count <= 0) continue
            const wr = await getPlatform().fs.writeText(f.path, res.content)
            if (!wr?.success) { failed++; continue }
            const now = Date.now()
            f.content = res.content
            f.contentLoaded = true
            f.size = res.content.length
            f.mtime = now
            const manifest = buildManifest.value || {}
            if (manifest[f.path]) {
                manifest[f.path].hash = kbTextHash(res.content)
                manifest[f.path].size = res.content.length
                manifest[f.path].mtime = now
            }
            changedFiles++
            totalLinks += res.count
            recordFileHistory(f.path, 'links-repaired', zh ? `重命名后自动修复 ${res.count} 个内部链接` : `Repaired ${res.count} internal link(s) after rename`, {
                fromPath: mappings.length === 1 ? mappings[0].oldPath : undefined,
                toPath: mappings.length === 1 ? mappings[0].newPath : undefined,
                count: res.count,
            })
        } catch (e) {
            console.warn('[知识库] 修复内部链接失败:', f.path, e)
            failed++
        }
    }
    return { files: changedFiles, links: totalLinks, failed }
}

/**
 * 重命名知识库文件：保留扩展名；重命名原始 PDF/Word 时同步重命名已有同名转换稿；
 * 自动更新所有内部路径引用并修复 Markdown/Wiki 链接。同名目标已存在时拒绝。
 */
async function renameKbFile(path: string) {
    const zh = store.locales === 'zh'
    if (fileRenameInProgress || normalizeState.value.converting) {
        ElMessage.info(zh ? '有文件正在处理，请稍后再重命名' : 'A file operation is running; rename later')
        return
    }
    const oldFile = (files.value as any[]).find((f: any) => kbFileKey(f.path) === kbFileKey(path))
    if (!oldFile) return
    const oldPath = String(oldFile.path)
    const oldName = kbFileBaseName(oldPath)
    const oldExt = kbFileExtension(oldPath)
    let inputValue = ''
    try {
        const res = await ElMessageBox.prompt(
            zh
                ? `将“${oldName}”重命名为：\n保留原扩展名；若这是已有的 PDF/Word 原件且存在转换稿，转换稿会一起重命名，并自动修复知识库内所有内部链接。`
                : `Rename "${oldName}" to:\nKeep the extension. If this source PDF/Word has a converted note, both are renamed and all internal links in the knowledge base are repaired.`,
            zh ? '重命名文件' : 'Rename file',
            {
                confirmButtonText: zh ? '重命名并修复链接' : 'Rename & repair links',
                cancelButtonText: zh ? '取消' : 'Cancel',
                inputValue: oldName,
                closeOnClickModal: false,
            },
        )
        inputValue = String((res as any)?.value || '').trim()
    } catch { return }
    if (!inputValue || inputValue === oldName) return
    if (/[\\/:*?"<>|]/.test(inputValue) || inputValue === '.' || inputValue === '..') {
        ElMessage.warning(zh ? '文件名不能包含 \\ / : * ? " < > | 等字符' : 'File name cannot contain \\ / : * ? " < > |')
        return
    }
    let newName = inputValue
    const inputExt = kbFileExtension(newName)
    if (!inputExt) newName += oldExt
    else if (inputExt.toLowerCase() !== oldExt.toLowerCase()) {
        ElMessage.warning(zh ? '重命名时请保留原文件扩展名' : 'Keep the original file extension when renaming')
        return
    }
    if (newName === oldName) return
    const dir = oldPath.replace(/\\/g, '/').replace(/\/[^/]*$/, '')
    const newPath = `${dir}/${newName}`
    const mappings: KbPathMapping[] = [{ oldPath, newPath }]
    // 原始 PDF/Word 重命名时，已有同名转换稿同步重命名，保持配对关系
    if (oldExt !== '.md' && (isPdfFile(oldExt) || isWordFile(oldExt))) {
        const mdOld = mdPathOf(oldPath)
        const mdFile = (files.value as any[]).find((f: any) => kbFileKey(f.path) === kbFileKey(mdOld))
        if (mdFile) {
            const mdNew = `${dir}/${kbFileStem(newName)}.md`
            if (kbFileKey(mdOld) !== kbFileKey(mdNew)) mappings.push({ oldPath: mdFile.path, newPath: mdNew })
        }
    }
    const oldKeys = new Set(mappings.map((m) => kbFileKey(m.oldPath)))
    const targetKeys = new Set(mappings.map((m) => kbFileKey(m.newPath)))
    if (targetKeys.size !== mappings.length) {
        ElMessage.warning(zh ? '重命名目标发生冲突' : 'Rename targets conflict')
        return
    }
    const conflict = (files.value as any[]).find((f: any) =>
        !oldKeys.has(kbFileKey(f.path)) && targetKeys.has(kbFileKey(f.path)))
    if (conflict) {
        ElMessage.warning(zh ? `目标已存在：${kbFileBaseName(conflict.path)}` : `Target already exists: ${kbFileBaseName(conflict.path)}`)
        return
    }

    const job = startFileJob('rename', oldName, oldPath, newPath)
    updateFileJob(job.id, { status: 'running', message: zh ? '正在重命名…' : 'Renaming…' })
    fileRenameInProgress = true
    markKbSelfWrite(60000)
    const done: KbPathMapping[] = []
    try {
        for (const m of mappings) {
            const r: any = await getPlatform().fs.renameFile(m.oldPath, kbFileBaseName(m.newPath))
            if (!r?.success) throw new Error(r?.error || (zh ? '重命名失败' : 'Rename failed'))
            const actual = r.newPath ? String(r.newPath) : m.newPath
            done.push({ oldPath: m.oldPath, newPath: actual })
            m.newPath = actual
            markKbSelfWrite(2500)
        }
    } catch (e: any) {
        // 平台重命名阶段失败：回滚已经完成的映射，不动内存数据
        for (let i = done.length - 1; i >= 0; i--) {
            try { await getPlatform().fs.renameFile(done[i].newPath, kbFileBaseName(done[i].oldPath)) } catch { /* 回滚尽力而为 */ }
        }
        const msg = String(e?.message || e || (zh ? '重命名失败' : 'Rename failed'))
        updateFileJob(job.id, { status: 'failed', endedAt: Date.now(), retryable: false, message: msg })
        recordFileHistory(oldPath, 'error', zh ? '重命名失败' : 'Rename failed', { detail: msg })
        fileRenameInProgress = false
        markKbSelfWrite(1200)
        ElMessage.error(msg)
        return
    }

    try {
        const refs = migrateKbFileReferences(mappings)
        const selectedNew = (mappings.find((m) => kbFileKey(m.oldPath) === kbFileKey(oldPath)) || mappings[0]).newPath
        await refreshFileListPreservingState({ selectPath: selectedNew, reloadSelected: true })
        const now = Date.now()
        for (const m of mappings) {
            recordFileHistory(m.newPath, 'renamed', zh ? '重命名文件' : 'Renamed file', {
                fromPath: m.oldPath, toPath: m.newPath, at: now,
                detail: zh ? `已同步更新内部路径引用 ${refs} 处` : `${refs} internal path references updated`,
            })
        }
        const linkRes = await repairKbMarkdownLinksAfterRename(mappings, zh)
        if (linkRes.files > 0 && selectedFileIndex.value >= 0
            && String(files.value[selectedFileIndex.value]?.extension || '').toLowerCase() === '.md') {
            try { await previewFile(selectedFileIndex.value) } catch { /* 预览刷新失败不影响重命名 */ }
        }
        try { await refreshFileListPreservingState({ selectPath: selectedNew, reloadSelected: true }) } catch { /* 忽略元数据刷新失败 */ }
        await detectFileChanges()
        scheduleRefreshAtlas(120)
        const msg = zh
            ? `已重命名${mappings.length > 1 ? '源文件与转换稿' : ''}，更新 ${refs} 处内部引用，修复 ${linkRes.files} 个文件中的 ${linkRes.links} 个链接${linkRes.failed ? `（${linkRes.failed} 个文件修复失败）` : ''}`
            : `Renamed${mappings.length > 1 ? ' source and converted note' : ''}: ${refs} references updated; ${linkRes.links} links repaired in ${linkRes.files} files${linkRes.failed ? ` (${linkRes.failed} failed)` : ''}`
        updateFileJob(job.id, { status: linkRes.failed ? 'failed' : 'success', endedAt: Date.now(), targetPath: selectedNew, message: msg, retryable: false })
        kb_state.value = msg
        if (linkRes.failed) ElMessage.warning(msg)
        else ElMessage.success(msg)
    } catch (e: any) {
        const msg = String(e?.message || e || (zh ? '重命名后更新引用失败' : 'Failed to update references after rename'))
        updateFileJob(job.id, { status: 'failed', endedAt: Date.now(), retryable: false, message: msg })
        recordFileHistory(mappings[0].newPath, 'error', zh ? '重命名后更新引用失败' : 'Post-rename reference update failed', { detail: msg })
        ElMessage.error(msg)
    } finally {
        fileRenameInProgress = false
        markKbSelfWrite(1500)
    }
}

/** 收件箱：选择文件 → 复制到知识库目录（同名不覆盖，复用副本名）→ 生成状态队列 → 自动转换可转换文档。 */
async function importFilesIntoWorkspace(preselected?: string[]) {
    const zh = store.locales === 'zh'
    if (!store.root) { ElMessage.warning(zh ? '请先选择知识库文件夹' : 'Select a KB folder first'); return }
    let paths: string[] = Array.isArray(preselected) ? preselected : []
    if (!paths.length) {
        paths = await getPlatform().dialog.pickFiles({
            filters: [
        { name: zh ? '知识文档' : 'Knowledge files', extensions: ['md', 'markdown', 'txt', 'pdf', 'doc', 'docx', 'xlsx', 'xls', 'pptx', 'csv', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac', 'opus'] },
                { name: zh ? '所有文件' : 'All files', extensions: ['*'] },
            ],
        }).catch(() => [] as string[])
    }
    if (!paths.length) return
    kbImportInProgress = true
    markKbSelfWrite(60000)
    try {
    const imported: string[] = []
    const total = paths.length
    for (let i = 0; i < paths.length; i++) {
        const sourcePath = paths[i]
        const name = kbFileBaseName(sourcePath)
        normalizeState.value.convertingText = `(${i + 1}/${total}) ${name}`
        const job = startFileJob('import', name, sourcePath)
        updateFileJob(job.id, { status: 'running', message: zh ? '正在复制到知识库…' : 'Copying into the knowledge base…' })
        try {
            const bytes = await getPlatform().fs.readBinary(sourcePath)
            if (!bytes) throw new Error(zh ? '无法读取源文件' : 'Cannot read source file')
            const hash = kbBytesHash(bytes)
            const existing = (files.value as any[]).find((f: any) => kbPathInsideRoot(store.root, f.path) && kbFileBaseName(f.path).toLowerCase() === name.toLowerCase())
            if (existing) {
                const rec = fileRegistry.value[kbFileKey(existing.path)]
                const existingHash = rec?.sourceHash || await readFileBytesHash(existing.path)
                if (existingHash && existingHash === hash) {
                    updateFileJob(job.id, { status: 'skipped', endedAt: Date.now(), message: zh ? '知识库中已有同名同内容文件，未重复导入' : 'Same name and content already exists; skipped' })
                    continue
                }
            }
            const copied = await getPlatform().fs.copyFile(sourcePath, store.root)
            if (!copied?.success || !(copied.newPath || copied.path)) throw new Error(copied?.error || (zh ? '复制失败' : 'Copy failed'))
            const newPath = String(copied.newPath || copied.path)
            const ext = kbFileExtension(newPath)
            patchFileRegistry(newPath, {
                role: ext === '.md' ? 'note' : 'original', originPath: sourcePath, sourceHash: hash, sourceSize: bytes.length,
                importedAt: Date.now(), lastError: '',
            })
          recordFileHistory(newPath, 'imported', zh ? '导入知识库' : 'Imported into the knowledge base', {
            fromPath: sourcePath, toPath: newPath, hash, size: bytes.length,
          })
          if (ext === '.md') {
            try {
              recordFileRevision(newPath, new TextDecoder('utf-8').decode(bytes), zh ? '导入文件' : 'Imported file', sourcePath)
            } catch { /* 解码失败不阻止导入 */ }
          }
          imported.push(newPath)
            const renamed = kbFileBaseName(newPath).toLowerCase() !== name.toLowerCase()
            updateFileJob(job.id, {
                status: 'success', endedAt: Date.now(), targetPath: newPath,
                message: renamed ? (zh ? `保留已有文件，新版本另存为 ${kbFileBaseName(newPath)}` : `Kept existing file; new version saved as ${kbFileBaseName(newPath)}`) : (zh ? '已复制到知识库目录' : 'Copied into the KB folder'),
            })
        } catch (e: any) {
            updateFileJob(job.id, { status: 'failed', endedAt: Date.now(), retryable: true, message: String(e?.message || e || (zh ? '导入失败' : 'Import failed')) })
        }
    }
    if (imported.length) {
        await refreshFileListPreservingState()
        const convertible = (files.value as any[]).filter((f: any) => imported.some((p) => kbFileKey(p) === kbFileKey(f.path)) && (isPdfFile(f.extension) || isWordFile(f.extension)))
        if (convertible.length) await normalizeFiles(convertible)
    }
    const ok = imported.length
    kb_state.value = zh ? `导入完成：成功 ${ok} 个，未导入 ${paths.length - ok} 个` : `Import done: ${ok} succeeded, ${paths.length - ok} not imported`
    } finally {
        kbImportInProgress = false
        markKbSelfWrite(1500)
    }
}

async function retryFileJob(job: KbFileJob) {
    if (!job || job.status !== 'failed') return
    const zh = store.locales === 'zh'
    if (job.kind === 'import' && job.sourcePath) {
        updateFileJob(job.id, { status: 'skipped', message: zh ? '已重新提交' : 'Resubmitted' })
        await importFilesIntoWorkspace([job.sourcePath])
        return
    }
    if (job.kind === 'convert') {
        const target = (files.value as any[]).find((f: any) => kbFileKey(f.path) === kbFileKey(job.sourcePath))
        if (!target) {
            updateFileJob(job.id, { status: 'failed', message: zh ? '源文件不在当前文件列表，无法重试' : 'Source is no longer present' })
            return
        }
        updateFileJob(job.id, { status: 'skipped', message: zh ? '已重新提交' : 'Resubmitted' })
        await normalizeFiles([target])
    }
}

function clearFinishedFileJobs() { fileJobs.value = fileJobs.value.filter((j) => j.status === 'failed' || j.status === 'queued' || j.status === 'running') }
function dismissFileJob(id: string) { fileJobs.value = fileJobs.value.filter((j) => j.id !== id) }

/** 从转换稿的“检查更新”：读取源文件与当前 Markdown，只在有差异时弹预览，不直接覆盖。 */
async function checkConvertedSource(mdPath: string, opts: { silent?: boolean } = {}): Promise<'busy' | 'no-source' | 'current' | 'review' | 'failed'> {
    if (normalizeState.value.converting) return 'busy'
    const zh = store.locales === 'zh'
    const mdFile = (files.value as any[]).find((f: any) => kbFileKey(f.path) === kbFileKey(mdPath))
    if (!mdFile) return 'no-source'
    const rec = fileRegistry.value[kbFileKey(mdPath)] || {}
    const source = findConvertedSourceFor(mdFile)
    if (!source) {
        if (!opts.silent) ElMessage.info(zh ? '没有找到生成这份转换稿的 PDF/Word 原文档' : 'No PDF/Word source found for this converted note')
        return 'no-source'
    }
    const job = startFileJob('convert', mdFile.label || '', source.path, mdPath)
    updateFileJob(job.id, { status: 'running', message: zh ? '正在检查源文档变化…' : 'Checking source changes…' })
    try {
        const sourceHash = await readFileBytesHash(source.path)
        const oldRaw: any = await getPlatform().fs.readText(mdPath)
        const oldContent = typeof oldRaw === 'object' ? String(oldRaw?.content || '') : String(oldRaw || '')
        const mdHash = kbTextHash(oldContent)
        if (rec.generatedHash === mdHash && (rec.sourceHash === sourceHash || rec.dismissedSourceHash === sourceHash)) {
            patchFileRegistry(mdPath, { conversionStatus: 'current', sourceHash, lastError: '' })
            recordFileHistory(mdPath, 'conversion-checked', zh ? '检查源文档：转换稿已是最新' : 'Source checked: converted note is current', { fromPath: source.path })
            updateFileJob(job.id, { status: 'success', endedAt: Date.now(), message: zh ? '转换稿已是最新，原文档没有新变化' : 'Converted note is already current' })
            if (!opts.silent) ElMessage.info(zh ? '转换稿已是最新' : 'Converted note is up to date')
            return 'current'
        }
        const newContent = await renderConvertibleMarkdown(source)
        if (newContent === oldContent) {
            patchFileRegistry(mdPath, { role: 'converted', derivedFrom: source.path, sourceHash, generatedHash: mdHash, generatedAt: Date.now(), conversionStatus: 'current', lastError: '', dismissedSourceHash: '' })
            recordFileHistory(mdPath, 'conversion-checked', zh ? '检查源文档：内容一致' : 'Source checked: content matches', { fromPath: source.path })
            updateFileJob(job.id, { status: 'success', endedAt: Date.now(), message: zh ? '内容一致，无需更新' : 'No content changes' })
            if (!opts.silent) ElMessage.info(zh ? '转换稿与原文档内容一致' : 'Converted note already matches the source')
            return 'current'
        }
        const mode = rec.generatedHash ? (rec.generatedHash === mdHash ? 'outdated' : 'conflict') : 'conflict'
        enqueueConversionReview({
            targetPath: mdPath, sourcePath: source.path, oldContent, newContent, sourceHash,
            mode, stats: textDiffStats(oldContent, newContent),
        })
        patchFileRegistry(mdPath, { conversionStatus: mode === 'outdated' ? 'changed' : 'conflict', lastError: '' })
        recordFileHistory(mdPath, 'conversion-conflict', mode === 'outdated'
            ? (zh ? '源文档有更新，等待确认是否更新转换稿' : 'Source changed; waiting to confirm conversion update')
            : (zh ? '源文档变化且当前笔记有修改，等待人工选择' : 'Source changed and note was edited; waiting for manual choice'), {
            fromPath: source.path, detail: `${textDiffStats(oldContent, newContent).oldLines} → ${textDiffStats(oldContent, newContent).newLines}`,
        })
        updateFileJob(job.id, { status: 'success', endedAt: Date.now(), message: zh ? '发现差异，等待确认是否更新' : 'Changes found; waiting for confirmation' })
        return 'review'
    } catch (e: any) {
        const message = String(e?.message || e || (zh ? '检查失败' : 'Check failed'))
        patchFileRegistry(mdPath, { lastError: message })
        recordFileHistory(mdPath, 'error', zh ? '检查源文档失败' : 'Source check failed', { detail: message })
        updateFileJob(job.id, { status: 'failed', endedAt: Date.now(), retryable: true, message })
        return 'failed'
    }
}

/** 预览中的选择：keep = 保留当前笔记并忽略该源版本；update = 备份旧稿后写入新转换稿。 */
async function resolveConversionReview(choice: 'keep' | 'update') {
    const rv = conversionReview.value
    if (!rv) return
    const zh = store.locales === 'zh'
    if (choice === 'keep') {
        const rec = fileRegistry.value[kbFileKey(rv.targetPath)] || {}
        patchFileRegistry(rv.targetPath, { ...dismissConversionChange(rec, rv.sourceHash), lastError: '' })
        recordFileHistory(rv.targetPath, 'conversion-kept', zh ? '保留当前笔记，忽略此源文档版本' : 'Kept current note; ignored this source version', {
            fromPath: rv.sourcePath, toPath: rv.targetPath, hash: rv.sourceHash,
        })
        dismissConversionReview()
        ElMessage.info(zh ? '已保留当前笔记；原文档这一版本不再提醒，修改原文后会再次检测' : 'Kept the current note; this source version will not prompt again')
        return
    }
    try {
        markKbSelfWrite(60000)
        const write = await getPlatform().fs.writeText(rv.targetPath, rv.newContent)
        if (!write?.success) throw new Error(write?.error || 'write failed')
        const now = Date.now()
        const oldRec = fileRegistry.value[kbFileKey(rv.targetPath)] || {}
        recordFileRevision(rv.targetPath, rv.oldContent, zh ? '更新前备份' : 'Backup before update', rv.sourcePath)
        recordFileRevision(rv.targetPath, rv.newContent, zh ? '从源文档更新' : 'Updated from source', rv.sourcePath)
        patchFileRegistry(rv.targetPath, {
            role: 'converted', derivedFrom: rv.sourcePath, sourceHash: rv.sourceHash,
            generatedHash: kbTextHash(rv.newContent), generatedAt: now, conversionStatus: 'current',
            backupContent: rv.oldContent, backupAt: now, dismissedSourceHash: '', lastError: '',
        })
        recordFileHistory(rv.targetPath, 'conversion-updated', zh ? '从源文档更新转换稿，旧稿已备份' : 'Converted note updated from source; old draft backed up', {
            fromPath: rv.sourcePath, toPath: rv.targetPath, hash: rv.sourceHash, size: rv.newContent.length,
        })
        const f = (files.value as any[]).find((x: any) => kbFileKey(x.path) === kbFileKey(rv.targetPath))
        if (f) { f.content = rv.newContent; f.contentLoaded = true; f.size = rv.newContent.length; f.mtime = now }
        // 旧摘要/摘要向量不代表新内容：清掉派生摘要，并让健康状态提示缺摘要与待增量更新。
        fileSummaries.value.delete(rv.targetPath)
        fileIndex.value.delete(rv.targetPath)
        scanSummaryStatus()
        await detectFileChanges()
        try { await refreshFileListPreservingState({ selectPath: rv.targetPath }) } catch { /* 忽略元数据刷新失败 */ }
        markKbSelfWrite(1500)
        dismissConversionReview()
        ElMessage.success(zh ? '转换稿已更新，旧稿已备份到 .kb；请在「处理」面板运行「处理知识库」刷新切片/摘要' : 'Converted note updated; old draft backed up in .kb. Run Process knowledge base from the Processing panel to refresh slices/summary')
    } catch (e: any) {
        ElMessage.error(String(e?.message || e || (zh ? '更新转换稿失败' : 'Failed to update converted note')))
    }
}

// ====================== 文件摘要状态（判断 + 批量生成缺失摘要） ======================
// 摘要状态：统计文件列表中「缺少摘要」的 Markdown 文档（无论是否已切片）；批量生成复用 summarize_file 原语
const summaryState = ref({
    total: 0,            // Markdown 文档总数
    missing: 0,          // 缺少摘要的文档数
    generating: false,   // 是否正在批量生成
    generatingText: ''   // 生成进度文本
})
const summaryTargets = ref<any[]>([])

/** 文件是否已有摘要（优先 LLM 推理 fileIndex；其次 fileSummaries / frontmatter·attributes 中的 摘要/summary/abstract） */
const hasFileSummary = (file: any): boolean => {
    if (!file?.path) return false
    const idx = fileIndex.value.get(file.path)
    if (idx?.content) return true
    const fs = fileSummaries.value.get(file.path)
    if (fs?.content) return true
    const a = file.attributes || {}
    if (a.summary || a.摘要 || a.abstract) return true
    return false
}

/** 文件管理行/筛选使用的角色与健康状态（纯派生，不写盘）。 */
const fileHealthMap = computed<Record<string, { role: KbFileRole; states: KbFileHealthState[] }>>(() => {
    const map: Record<string, { role: KbFileRole; states: KbFileHealthState[] }> = {}
    const added = new Set((fileChanges.value?.added || []).map(kbFileKey))
    const modified = new Set((fileChanges.value?.modified || []).map(kbFileKey))
    const deleted = new Set((fileChanges.value?.deleted || []).map(kbFileKey))
    for (const f of files.value as any[]) {
        const key = kbFileKey(f.path)
        const role = classifyKbFileRole(f, files.value as any[], fileRegistry.value)
        const stats = fileSliceStats.value[f.path] || { total: 0, ready: 0 }
        const ext = String(f.extension || '').toLowerCase()
        const changeType = deleted.has(key) ? 'deleted' : modified.has(key) ? 'modified' : added.has(key) ? 'added' : ''
        const states = computeKbFileHealth({
            extension: ext,
            role,
            sliceCount: stats.total,
            embeddedCount: stats.ready,
            hasSummary: hasFileSummary(f),
            changeType,
            hasMarkdownPair: ext === '.md' ? true : hasCorrespondingMd(f, files.value as any[]),
            convertible: isPdfFile(ext) || isWordFile(ext),
            record: fileRegistry.value[key] || null,
        })
        map[key] = { role, states }
    }
    return map
})

/** 扫描文件摘要状态：统计文件列表中缺少摘要的 Markdown 文档 */
const scanSummaryStatus = () => {
    if (!store.root) {
        summaryState.value = { total: 0, missing: 0, generating: false, generatingText: '' }
        summaryTargets.value = []
        return
    }
    const targets: any[] = []
    let total = 0
    for (const f of files.value) {
        if ((f.extension || '').toLowerCase() !== '.md') continue
        total++
        if (!hasFileSummary(f)) targets.push(f)
    }
    summaryState.value.total = total
    summaryState.value.missing = targets.length
    summaryTargets.value = targets
}

/** 读取 Markdown 正文（去除 frontmatter），供未切片文档生成摘要用 */
const readMdBody = async (file: any): Promise<string> => {
    let content = (typeof file.content === 'string' && file.content) ? file.content : ''
    if (!content) {
        try {
            const r: any = await getPlatform().fs.readText(file.path)
            content = (typeof r === 'object' && r !== null) ? (r.content || '') : (r ?? '')
            // 顺手缓存：后续预览/切片不再重复读盘（初始化已不再预读全文）
            file.content = content
            file.contentLoaded = true
        } catch (e) {
            console.error('读取文件内容失败（生成摘要）:', file.path, e)
            return ''
        }
    }
    return stripFrontmatter(content || '').trim()
}

/** 批量生成缺少摘要的 Markdown 文档摘要：
 *  已切片文档用其切片文本（与知识库管线一致）；未切片文档以整篇正文作为单个块喂给 summarize_file，
 *  统一复用 summarize_file → fileIndex + 回写 frontmatter。 */
const generateFileSummaries = async () => {
    if (summaryState.value.generating) return
    const targets = summaryTargets.value
    if (targets.length === 0) {
        ElMessage.info(store.locales == 'zh' ? '文件均已有摘要' : 'All docs already have summaries')
        return
    }

    summaryState.value.generating = true
    summaryState.value.generatingText = ''
    let skippedEmpty = 0
    try {
        // 为缺失目标收集喂给 summarize_file 的切片：优先真实切片；未切片文档用整篇正文
        const blocksCtx: any[] = []
        for (const t of targets) {
            const real = blocks.value.filter((b: any) => b.filePath === t.path)
            if (real.length > 0) {
                blocksCtx.push(...real)
                continue
            }
            const body = await readMdBody(t)
            if (!body) { skippedEmpty++; continue }
            blocksCtx.push({ filePath: t.path, A: body })
        }
        if (blocksCtx.length === 0) {
            ElMessage.warning(store.locales == 'zh' ? '没有可生成摘要的内容（文档为空？）' : 'No content to summarize (empty docs?)')
            return
        }
        const ingestCtx: IngestionContext = {
            blocks: blocksCtx,
            config: {
                url: model.value.url,
                embed: model.value.embed,
                chat: model.value.chat,
                process: model.value.process,
                processPrompt: model.value.processPrompt,
                fileSummaryPrompt: getConfiguredIngestPrompt('fileSummaryPrompt') || undefined,
                think: model.value.think,
            },
            services: kbAi.buildIngestionServices(buildKbSpec(), {
                // 推理摘要回写文件 frontmatter（持久化）
                syncFileSummary: (fp: string, s: string) => syncFileSummaryToFrontmatter(fp, s),
            }),
            fileIndex: fileIndex.value as Map<string, any>,
            onProgress: (msg: string) => { summaryState.value.generatingText = msg },
            isCancelled: () => !summaryState.value.generating,
        }
        const r = await summarizeFile(ingestCtx, {})
        // 摘要索引已写入：自增版本号触发依赖它的 computed 刷新（当前选中文件摘要即时更新）
        fileIndexVersion.value++
        scanSummaryStatus()
        // 摘要回写改变文件 mtime/size，刷新构建清单避免下次被误判为文件变更
        await refreshBuildManifest()
        const skipText = skippedEmpty > 0
            ? (store.locales == 'zh' ? `（${skippedEmpty} 个空文档跳过）` : ` (${skippedEmpty} empty skipped)`)
            : ''
        kb_state.value = store.locales == 'zh'
            ? `文件摘要生成完成：成功 ${r.processed} / 失败 ${r.failed}${skipText}`
            : `Summaries generated: ok ${r.processed} / fail ${r.failed}${skipText}`
        ElMessage.success(store.locales == 'zh'
            ? `文件摘要生成完成：成功 ${r.processed} 个 / 失败 ${r.failed} 个${skipText}`
            : `Summaries generated: ${r.processed} ok / ${r.failed} failed${skipText}`)
    } catch (e) {
        console.error('批量生成文件摘要失败:', e)
        kb_state.value = store.locales == 'zh' ? '文件摘要生成失败' : 'Summary generation failed'
        ElMessage.error(store.locales == 'zh' ? '文件摘要生成失败' : 'Summary generation failed')
    } finally {
        summaryState.value.generating = false
        scanSummaryStatus()
    }
}

const reasoning = async function(i: number): Promise<{ ok: boolean; error?: string }> {
    let qBuffer = ''
    // 「生成选择题选项」打开 → 换用选择题提示词；否则沿用可自定义的纯问答提示词。
    // 两份提示词是**整份替换**而不是追加：输出格式必须唯一，否则解析器分不清
    // 一个「答案：」属于上一题的选项还是新一条问答。
    const ingestPrompt = getConfiguredIngestPrompt('processPrompt')
    const basePrompt = ingestPrompt || model.value.processPrompt
    const prompt = wantsChoiceQuestions() ? choiceQuestionPrompt(store.locales === 'zh') : basePrompt
    let history = [{role: 'user', content: prompt + blocks.value[i].A}];
    try {
        await kbStreamChat(history, (chunk) => { qBuffer += chunk }, { think: false });
        const qText = (qBuffer || '').trim();
        if (!qText) throw new Error("推理结果为空");
        // 解析“问题 + 答案”成对（答案缺省时兼容旧纯问题列表）；问题→text、答案→extraAnswer 分开存储
        // 选择题：选项→choiceMap（下标与 texts 对齐），答案已归一成选项标签
        const pairs = parseQuestionAnswerPairs(qText)
        const texts = pairs.map(p => p.text).filter(Boolean)
        const answers = pairs.map(p => p.answer)
        const choiceMaps = pairs.map(p => p.choiceMap)
        let vecs: (number[] | undefined)[] = []
        // 「提取时立即向量化」关闭（默认）时不在此嵌入：LM Studio 等单服务下对话/嵌入模型不能同时常驻，
        // 每条都换载模型会拖垮速度；改为全部推理结束后统一补一次（见 extractQuestionsWithProgress）
        if (texts.length && model.value.extractEmbedQuestions) {
            try {
                const embs = await kbEmbed(texts)
                vecs = texts.map((_, k) => embs?.[k])
            } catch (e) { console.warn('独立问题向量化失败', e) }
        }
        replaceBlockReasonedQuestions(blocks.value[i], texts, vecs, answers, choiceMaps)
        try { scheduleRefreshAtlas(120) } catch (e) {}
        return { ok: true }
    } catch (error: any) {
        console.error("处理失败:", error);
        // 以前这里只打日志：整批全部失败时 extractQuestionsWithProgress 仍会显示「问题提取完成」，
        // 用户看不到失败通知、也没有任何问题输出。返回失败让上层汇总状态并提示。
        return { ok: false, error: String(error?.message || error || '未知错误') }
    }
}

const extractQuestionsWithProgress = async function(startIndex: number = 0) {
    const totalBlocks = blocks.value.length
    extractProgress.value.totalCount = totalBlocks
    extractProgress.value.isRunning = true
    extractProgress.value.isPaused = false
    /** 失败切片下标（与首个错误一起汇总，避免“全部失败却显示完成”） */
    const failedIndices: number[] = []
    let firstError = ''
    
    for (let i = startIndex; i < totalBlocks; i++) {
        while (extractProgress.value.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 100))
            if (!extractProgress.value.isRunning) return
        }
        // 取消检查：停止提取会把 isRunning 置 false，这里立即退出（不再继续推理剩余切片）
        if (!extractProgress.value.isRunning) return

        // 方案 A：该切片在问题库中已有推理问题则跳过（问题不再存于切片）
        const bId = blocks.value[i]?.id
        if (bId && questionBank.value.some(q => q.srcBlockId === bId && q.origin === 'reasoned' && q.status !== 'merged')) continue
        
        extractProgress.value.currentIndex = i + 1
        saveExtractProgress()
        
        kb_state.value = store.locales === 'zh' ?
            `提取问题: ${i+1}/${totalBlocks} (${Math.round((i+1)/totalBlocks*100)}%)` :
            `Extracting: ${i+1}/${totalBlocks} (${Math.round((i+1)/totalBlocks*100)}%)`
        
        const result = await reasoning(i)
        if (!result.ok) {
            failedIndices.push(i)
            if (!firstError) firstError = result.error || ''
        }
    }
    
    // 失败切片：不要清掉进度、也不要显示“完成”；把断点退回到第一个失败切片，方便点「继续」重试
    if (failedIndices.length > 0) {
        extractProgress.value.isRunning = false
        extractProgress.value.isPaused = false
        extractProgress.value.currentIndex = failedIndices[0]
        saveExtractProgress()
        const failedText = store.locales === 'zh'
            ? `问题提取失败：${failedIndices.length}/${totalBlocks} 个切片没有产出（${firstError || '模型未返回内容'}）。已保留进度，可修复配置后点「继续」重试。`
            : `Question extraction failed: ${failedIndices.length}/${totalBlocks} slices produced nothing (${firstError || 'empty model response'}). Progress is kept — fix the config and click Resume to retry.`
        kb_state.value = failedText
        ElMessage.error(failedText)
        return
    }
    
    // 未开启「提取时立即向量化」→ 推理全部结束后统一补一次问题向量：
    // 同一嵌入模型只加载一次，避免 LM Studio 在对话/嵌入模型间反复换载（硬件不足时尤其明显）
    let filled = 0
    let missing = 0
    if (!model.value.extractEmbedQuestions) {
        missing = questionBank.value.filter(q => q.status !== 'merged' && q.text && !(q.qVector && q.qVector.length)).length
        if (missing > 0) {
            kb_state.value = store.locales === 'zh'
                ? `提取完成：正在统一补齐 ${missing} 条问题向量（一次性完成，避免反复切换嵌入模型）...`
                : `Extraction done: embedding ${missing} questions in one pass (avoids repeated model swaps)...`
            // 统一补齐期间仍响应「暂停 / 停止提取」（每批前检查一次）
            filled = await embedMissingQuestionVectors(
                (msg) => { kb_state.value = msg },
                async () => {
                    while (extractProgress.value.isPaused) {
                        await new Promise(resolve => setTimeout(resolve, 100))
                        if (!extractProgress.value.isRunning) return false
                    }
                    return extractProgress.value.isRunning
                },
            )
        }
    }
    // 统一补齐期间被「停止提取」中断：保留已提取内容，只是不再显示完成提示
    if (!extractProgress.value.isRunning) {
        kb_state.value = store.locales === 'zh' ? '问题提取已停止' : 'Extraction stopped'
        return
    }
    // 问题已提取，但向量化一条都没成功：不能显示“全部完成”，否则用户以为可以检索了
    if (filled === 0 && questionBank.value.some(q => q.status !== 'merged' && q.text && !(q.qVector && q.qVector.length))) {
        const msg = store.locales === 'zh'
            ? '问题已提取，但向量化失败（嵌入模型 / 兜底嵌入来源不可用），检索暂时无法使用。请检查嵌入模型配置后重新向量化。'
            : 'Questions were extracted, but embedding failed (embedding model / fallback source unavailable), so retrieval cannot work yet. Check the embedding configuration and re-embed.'
        kb_state.value = msg
        ElMessage.error(msg)
        extractProgress.value.isRunning = false
        extractProgress.value.isPaused = false
        return
    }

    extractProgress.value.isRunning = false
    extractProgress.value.isPaused = false
    clearExtractProgress()
    if (missing > 0 && filled < missing) {
        const msg = store.locales === 'zh'
            ? `问题提取完成，但仍有 ${missing - filled} 条问题向量化失败（检查嵌入模型 / 兜底嵌入来源）`
            : `Extraction complete, but ${missing - filled} questions still failed to embed (check the embedding model / fallback source)`
        kb_state.value = msg
        ElMessage.warning(msg)
        return
    }
    kb_state.value = store.locales === 'zh'
        ? `问题提取完成！${filled > 0 ? `已统一向量化 ${filled} 条问题` : ''}`
        : `Extraction complete!${filled > 0 ? ` Embedded ${filled} questions in one pass` : ''}`
}

const continueExtract = async () => {
    if (extractProgress.value.isPaused) {
        extractProgress.value.isPaused = false
        extractProgress.value.isRunning = true
        await extractQuestionsWithProgress(extractProgress.value.currentIndex)
    } else if (loadExtractProgress()) {
        kb_state.value = store.locales === 'zh' ? 
            `从保存的进度恢复问题提取: ${extractProgressText.value}` : 
            `Resuming extraction from saved progress: ${extractProgressText.value}`
        await extractQuestionsWithProgress(extractProgress.value.currentIndex)
    } else {
        kb_state.value = store.locales === 'zh' ? '没有可恢复的问题提取进度，请重新开始' : 'No extraction progress to resume'
    }
}

const startExtract = async () => {
    if (extractProgress.value.isRunning) {
        kb_state.value = store.locales === 'zh' ? '问题提取已在运行中' : 'Extraction already running'
        return
    }
    if (!store.root) {
        kb_state.value = store.locales === 'zh' ? '请先选择知识库文件夹' : 'Please select a KB folder first'
        return
    }
    // 知识库就绪后再推理：自动知识库且尚无切片 → 先自动切片一次，等准备完成再继续提取问题
    if (!blocks.value.length && !isKbLoaded.value) {
        kb_state.value = store.locales === 'zh'
            ? '知识库尚未切片，正在自动切片，完成后继续提取问题...'
            : 'KB not sliced yet — slicing first, then extracting questions...'
        await sliceOnly(true)
    }
    if (!blocks.value.length) {
        kb_state.value = store.locales === 'zh'
            ? (isKbLoaded.value ? '该 .kb 知识库没有切片内容，请重新切片后保存' : '没有可提取问题的切片')
            : (isKbLoaded.value ? 'This .kb has no slices — re-slice and save' : 'No slices to extract questions from')
        return
    }
    clearExtractProgress()
    extractProgress.value.startTime = Date.now()
    await extractQuestionsWithProgress(0)
}

const stopExtract = () => {
    extractProgress.value.isRunning = false
    extractProgress.value.isPaused = false
    clearExtractProgress()
    kb_state.value = store.locales === 'zh' ? '问题提取已停止' : 'Extraction stopped'
}

// ===== 处理管线：按当前策略的 ingestionSteps 统一执行（semantic_enhance / extract_entities 等） =====
const ingestRunning = ref(false)
const ingestStats = ref<Record<string, { processed: number; failed: number }>>({})

/** 读取当前策略处理管线中配置的步骤级提示词（semantic_enhance 的 processPrompt / summarize_file 的 fileSummaryPrompt） */
const getConfiguredIngestPrompt = (key: 'processPrompt' | 'fileSummaryPrompt'): string => {
    const def = getStrategies().find(s => s.id === queryMethod.value)
    if (!def?.ingestionSteps?.length) return ''
    for (const st of def.ingestionSteps) {
        if (st.params?.[key]) return st.params[key]
    }
    return ''
}

/** 当前策略的 semantic_enhance 步骤是否显式要求生成选择题选项（未设置时跟随全局开关） */
const stepWantsChoice = (): boolean | null => {
    const def = getStrategies().find(s => s.id === queryMethod.value)
    const st = def?.ingestionSteps?.find(s => 'choiceQuestionPrompt' in (s.params || {}))
    if (!st) return null
    return !!st.params.choiceQuestionPrompt
}

/** 本次问题推理是否产出选择题选项：步骤级设置优先，否则用全局「处理配置」开关 */
const wantsChoiceQuestions = (): boolean => stepWantsChoice() ?? !!model.value.questionChoiceOptions

const runStrategyIngestion = async (strategyId?: string) => {
    const sid = strategyId || queryMethod.value
    if (ingestRunning.value) {
        ElMessage.info(store.locales == 'zh' ? '处理管线已在运行中' : 'Ingestion pipeline already running')
        return
    }
    const def = getStrategies().find(s => s.id === sid)
    if (!def || !def.ingestionSteps?.length) {
        ElMessage.info(store.locales == 'zh' ? '该策略没有配置处理管线' : 'This strategy has no ingestion pipeline')
        return
    }
    if (!blocks.value.length) {
        ElMessage.warning(store.locales == 'zh' ? '没有切片数据，请先切片' : 'No slices, please slice first')
        return
    }

    ingestRunning.value = true
    ingestStats.value = {}
    kb_state.value = store.locales == 'zh' ? '处理管线执行中...' : 'Ingestion pipeline running...'
    resetPrepState()
    prepState.active = true
    // 应用策略处理管线的步骤级参数（semantic_enhance 的 processPrompt、summarize_file 的 fileSummaryPrompt 覆盖全局默认）
    const ingestSteps = def.ingestionSteps || []
    let stepProcessPrompt = ''
    let stepFileSummaryPrompt = ''
    for (const st of ingestSteps) {
        if (!st.params) continue
        if (st.params.processPrompt) stepProcessPrompt = st.params.processPrompt
        if (st.params.fileSummaryPrompt) stepFileSummaryPrompt = st.params.fileSummaryPrompt
    }
    // 状态栏：每个处理原语一个步骤（label 用原语元数据，如"切片语义增强"/"文件语义增强"）
    prepState.steps = ingestSteps.map(st => ({
        step: PRIMITIVE_META[st.primitive]?.label || st.primitive,
        status: 'pending' as const,
        detail: '',
    }))
    const baseCtx: IngestionContext = {
        blocks: blocks.value as any,
        config: {
            url: model.value.url,
            embed: model.value.embed,
            chat: model.value.chat,
            process: model.value.process,
            processPrompt: stepProcessPrompt || model.value.processPrompt,
            fileSummaryPrompt: stepFileSummaryPrompt || undefined,
            think: model.value.think,
        },
        services: kbAi.buildIngestionServices(buildKbSpec(), {
            // 推理摘要写回文件 frontmatter（持久化）
            syncFileSummary: (fp: string, s: string) => syncFileSummaryToFrontmatter(fp, s),
        }),
        fileIndex: fileIndex.value as Map<string, any>,
        // 问题语义增强：传入问题库（有文本缺向量的问题会被补全问题向量）
        questions: questionBank.value as any,
        isCancelled: () => !ingestRunning.value,
    }

    try {
        // 逐个原语执行，实时进度显示在底部状态栏对应步骤
        for (let si = 0; si < ingestSteps.length; si++) {
            const st = ingestSteps[si]
            const fn = INGESTION_PRIMITIVES[st.primitive]
            if (!fn) continue
            setPrepStep(si, 'running', store.locales == 'zh' ? '执行中...' : 'Running...')
            const stepCtx: IngestionContext = {
                ...baseCtx,
                onProgress: (msg: string) => {
                    kb_state.value = msg
                    setPrepStep(si, 'running', msg)
                },
            }
            try {
                const r = await fn(stepCtx, st.params)
                const processed = (r as any)?.processed ?? 0
                const failed = (r as any)?.failed ?? 0
                ingestStats.value[st.primitive] = { processed, failed }
                setPrepStep(si, 'done', store.locales == 'zh' ? `成功 ${processed} / 失败 ${failed}` : `ok ${processed} / fail ${failed}`)
            } catch (e) {
                console.error(`处理原语 ${st.primitive} 失败:`, e)
                ingestStats.value[st.primitive] = { processed: 0, failed: 0 }
                setPrepStep(si, 'error', store.locales == 'zh' ? '执行失败' : 'Failed')
            }
        }
        try { scheduleRefreshAtlas(120) } catch (e) {}
        const doneText = Object.entries(ingestStats.value)
            .map(([k, v]) => `${(PRIMITIVE_META as Record<string, { label: string }>)[k]?.label || k}: 成功${v.processed}/失败${v.failed}`)
            .join('，')
        kb_state.value = store.locales == 'zh'
            ? `处理管线完成（${doneText}）`
            : `Ingestion complete (${doneText})`
    } catch (error) {
        console.error('处理管线执行失败:', error)
        kb_state.value = store.locales == 'zh' ? '处理管线执行失败' : 'Ingestion pipeline failed'
    } finally {
        prepState.active = false
        ingestRunning.value = false
        // 摘要回写会改变文件 mtime/size，刷新构建清单避免下次被误判为文件变更
        if (ingestSteps.some(st => st.primitive === 'summarize_file')) {
            refreshBuildManifest()
        }
        // 处理管线可能写入文件摘要（summarize_file），刷新摘要状态
        scanSummaryStatus()
    }
}

/** 确保处理管线就绪：策略需要语义增强/文件增强时，若对应向量未生成则自动执行处理管线 */
const ensureIngestionReady = async (sid: string): Promise<boolean> => {
    const def = getStrategies().find(s => s.id === sid)
    if (!def || !def.ingestionSteps?.length) return true
    if (blocks.value.length === 0) return true

    // 语义增强（semantic_enhance）：方案 A 起「语义增强」写的是**问题库的问题向量**
    // （切片的 Q/Q_vector 已被本原语主动清理），因此就绪判定必须看问题库，而不是切片：
    // 旧实现看 b.Q_vector，恒为 0 < blocks.length，导致每次提问都重跑整条处理管线
    // （上千问题逐批嵌入，慢机直接卡死）。
    const needSemantic = def.ingestionSteps.some(st => st.primitive === 'semantic_enhance')
    if (needSemantic) {
        const activeQuestions = questionBank.value.filter((q: any) => q && q.status !== 'merged' && String(q.text || '').trim())
        const missingVectors = activeQuestions.filter((q: any) => !(q.qVector && q.qVector.length)).length
        if (missingVectors > 0) {
            // 自动补向量只处理小批量：上千条问题逐批嵌入会把「提问」按钮卡住几分钟
            //（慢机上就是假死/被系统杀）。大批量交给问题页的「补全向量」显式入口。
            const AUTO_EMBED_MAX = 200
            if (missingVectors > AUTO_EMBED_MAX) {
                kb_state.value = store.locales === 'zh'
        ? `题库有 ${missingVectors} 条缺向量（超过自动补全上限 ${AUTO_EMBED_MAX}），本次按已有向量检索；可到「题库」页点「补全向量」。`
                    : `${missingVectors} questions lack vectors (auto-embed limit ${AUTO_EMBED_MAX}); retrieving with available vectors. Run "Embed missing" on the Questions page.`
                console.warn(`[KB] 跳过自动补问题向量：${missingVectors} 条`)
                return true
            }
            await runStrategyIngestion(sid)
            return true
        }
    }

    // 文件语义增强（summarize_file → fileIndex）：存在未生成摘要向量的文件时需补跑
    const needFile = def.ingestionSteps.some(st => st.primitive === 'summarize_file')
    if (needFile) {
        const filePaths = new Set(blocks.value.map((b: any) => b.filePath))
        let covered = 0
        for (const p of filePaths) {
            if (fileIndex.value.has(p) && fileIndex.value.get(p)?.vector) covered++
        }
        if (covered < filePaths.size) {
            await runStrategyIngestion(sid)
            return true
        }
    }

    return true
}

let sr: any = null

// ===== 增量更新（打开 KB 时自动检测文件变更） =====

/** 快速内容哈希：FNV-1a + djb2 双 32 位拼为 "hex-hex"（非加密，仅用于文件内容比对，碰撞概率约 2^-64） */
const contentHash = (s: string): string => {
    let h1 = 0x811c9dc5
    let h2 = 5381
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        h1 ^= c
        h1 = Math.imul(h1, 0x01000193)
        h2 = ((h2 << 5) + h2 + c) | 0
    }
    return (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16)
}

/** 读取 .md 文本并计算内容哈希（读取失败返回 null） */
const readFileContentHash = async (filePath: string): Promise<string | null> => {
    try {
        const result: any = await getPlatform().fs.readText(filePath)
        if (result && typeof result === 'object') {
            if (result.success === false) return null
            return contentHash(String(result.content ?? ''))
        }
        return contentHash(String(result ?? ''))
    } catch { return null }
}

/** 检测文件变更：两级判定 → { added, modified, deleted }
 *  ① 廉价筛子：与 buildManifest 比 size/mtime（不读文件内容）：size 不同 → 内容必变直接标修改；
 *  ② size 相同但 mtime 不同（疑似"仅 touch/同内容重写"）→ 读全文算内容哈希确认：
 *     内容一致则不标「修改」只静默同步 mtime；内容真变才标「修改」。
 *  旧基准（历史 .kb）无 hash 字段时惰性补录，首次按 mtime 差异保守判修改。 */
const detectFileChanges = async (): Promise<{ added: string[]; modified: string[]; deleted: string[] }> => {
    const changes = { added: [] as string[], modified: [] as string[], deleted: [] as string[] }
    if (!store.root) { fileChanges.value = changes; return changes }
    let fileList: any[] = []
    try {
        const r = await aikmIpc.invoke("getFilesRelation", store.root, 3)
        fileList = (r.fileList || []).filter((f: any) =>
            f.type === 'file' && (f.extension || '').toLowerCase() === '.md' && !f.path.toLowerCase().endsWith('.kb'))
    } catch { fileChanges.value = changes; return changes }
    const current: Record<string, any> = {}
    for (const f of fileList) current[f.path] = { size: f.size ?? 0, mtime: f.mtime ?? 0 }
    const prev = buildManifest.value || {}
    const pendingHash = new Map<string, any>()

    for (const [path, meta] of Object.entries(current)) {
        const p = prev[path]
        if (!p) { changes.added.push(path); continue }
        if (p.size !== meta.size) { changes.modified.push(path); continue }   // 字节数不同 → 内容必变，无需读哈希
        if (p.mtime === meta.mtime) continue                                  // size/mtime 均同 → 未变
        pendingHash.set(path, meta)                                           // size 同、mtime 异 → 待哈希确认
    }
    // ② 内容哈希确认：只对"疑似变更"文件并发读全文，避免全量扫描开销
    if (pendingHash.size > 0) {
        const hashed = await Promise.all(Array.from(pendingHash.keys()).map(async (path) => ({ path, hash: await readFileContentHash(path) })))
        for (const { path, hash } of hashed) {
            const meta = pendingHash.get(path)
            const p = prev[path]
            if (!meta || !p) continue
            if (hash === null) { changes.modified.push(path); continue }      // 读取失败：保守判修改
            if (p.hash === undefined || p.hash === null) {
                // 历史基准无内容哈希：补录当前哈希 + 同步 mtime，按 mtime 差异保守判修改（兼容旧 .kb）
                p.hash = hash
                p.mtime = meta.mtime
                changes.modified.push(path)
                continue
            }
            if (p.hash === hash) { p.mtime = meta.mtime; continue }           // 内容未变（仅 mtime 漂移）→ 不标，同步基准
            changes.modified.push(path)                                        // 内容真变 → 标修改
        }
    }
    for (const p of Object.keys(prev)) {
        if (!(p in current)) changes.deleted.push(p)
    }
    // 同步最近一次检测结果 → 文件标签页标记（新增/修改/删除）
    fileChanges.value = changes
    return changes
}

/** 最近一次检测到的文件变更（供「文件」标签页标记新增/修改/删除） */
const fileChanges = ref<{ added: string[]; modified: string[]; deleted: string[] }>({ added: [], modified: [], deleted: [] })

/** 文件变更总数（新增 + 修改 + 删除，供底部状态栏提示） */
const fileChangeTotal = computed(() =>
    fileChanges.value.added.length + fileChanges.value.modified.length + fileChanges.value.deleted.length)

/** 刷新构建清单（记录当前文件 size/mtime，作为下次增量基准）。
 *  内容未变的文件尽量保留已补录的 hash，避免重建时丢失内容基准；
 *  处理流程改写过的文件（size/mtime 变化）hash 留空，下次检测时惰性补录。 */
const refreshBuildManifest = async () => {
    if (!store.root) return
    try {
        const r = await aikmIpc.invoke("getFilesRelation", store.root, 3)
        const fileList = (r.fileList || []).filter((f: any) =>
            f.type === 'file' && (f.extension || '').toLowerCase() === '.md')
        const old = buildManifest.value || {}
        const manifest: Record<string, any> = {}
        for (const f of fileList) {
            const rec: any = { size: f.size ?? 0, mtime: f.mtime ?? 0 }
            const o = old[f.path]
            if (o && o.size === rec.size && o.mtime === rec.mtime && o.hash !== undefined && o.hash !== null) {
                rec.hash = o.hash
            }
            manifest[f.path] = rec
        }
        buildManifest.value = manifest
    } catch { /* 忽略 */ }
}

/** 路径归一 / 取文件名（用于「知识库记录的文件」与「文件夹现有文件」比对，容忍文件夹改名或移动） */
const normPathKey = (p: any) => String(p || '').replace(/\\/g, '/').toLowerCase()
const baseNameOf = (p: any) => String(p || '').replace(/\\/g, '/').split('/').pop() || ''

/**
 * 「缺失文件」：知识库构建清单里记录、但当前文件夹中已不存在的 .md 文件。
 * - 按完整路径或同名文件匹配（.kb 来自其它文件夹、或文件夹被改名/移动时也能正确识别）；
 * - 只做提示与手动清理，不会自动执行（切片仍保留，避免误删内容）；
 * - 未选择文件夹 / 无构建基准（自动知识库）时为空。
 */
const allMissingFiles = computed<string[]>(() => {
    if (!store.root) return []
    const recorded = Object.keys(buildManifest.value || {})
    if (recorded.length === 0) return []
    const havePaths = new Set<string>()
    const haveNames = new Set<string>()
    for (const f of files.value as any[]) {
        if (!f?.path) continue
        havePaths.add(normPathKey(f.path))
        const n = baseNameOf(f.path).toLowerCase()
        if (n) haveNames.add(n)
    }
    return recorded.filter((p) => {
        if (havePaths.has(normPathKey(p))) return false
        const n = baseNameOf(p).toLowerCase()
        return !(n && haveNames.has(n))
    })
})
const missingFiles = computed<string[]>(() => allMissingFiles.value.filter((p) => !fileRegistry.value[kbFileKey(p)]?.ignoredMissing))
const ignoredMissingFiles = computed<string[]>(() => allMissingFiles.value.filter((p) => !!fileRegistry.value[kbFileKey(p)]?.ignoredMissing))

/** 缺失文件影响预览：不修改任何数据。 */
const missingFileImpact = (path: string) => {
    const key = kbFileKey(path)
    const affectedBlocks = (blocks.value as any[]).filter((b: any) => kbFileKey(b.filePath) === key)
    const ids = new Set(affectedBlocks.map((b: any) => b.id))
    const affectedQuestions = (questionBank.value as any[]).filter((q: any) =>
        (q.srcBlockId && ids.has(q.srcBlockId)) || (q.answerBlocks || []).some((r: any) => r?.blockId && ids.has(r.blockId)))
    const affectedEntities = Array.from(globalEntities.value.values()).filter((e: any) =>
        (e.associatedBlocks || []).some((id: string) => ids.has(id)) || (e.evidence || []).some((r: any) => ids.has(r.blockId)))
    return { path, blocks: affectedBlocks.length, questions: affectedQuestions.length, entities: affectedEntities.length, hasSummary: fileSummaries.value.has(path) || fileIndex.value.has(path) }
}

const showMissingFileImpact = (path: string) => {
    const zh = store.locales === 'zh'
    const im = missingFileImpact(path)
    ElMessageBox.alert(
        zh
            ? `缺失文件：${path}\n\n受影响的数据：\n• 切片 ${im.blocks} 个\n• 问题 ${im.questions} 条\n• 实体 ${im.entities} 个仍引用这些切片\n• 摘要/索引 ${im.hasSummary ? '1 份' : '0 份'}\n\n这些数据目前仍保留；重新定位可恢复路径关联，清理则会移除上述派生数据（实体保留）。`
            : `Missing file: ${path}\n\nAffected data:\n• ${im.blocks} slices\n• ${im.questions} questions\n• ${im.entities} entities reference these slices\n• ${im.hasSummary ? '1' : '0'} summary/index\n\nNothing has been deleted. Relink restores the path association; cleanup removes derived data but keeps entities.`,
        zh ? '缺失文件影响预览' : 'Missing-file impact preview', { confirmButtonText: zh ? '知道了' : 'OK' },
    ).catch(() => {})
}

const toggleIgnoreMissingFile = (path: string) => {
    const rec = fileRegistry.value[kbFileKey(path)] || {}
    const nextIgnored = !rec.ignoredMissing
    patchFileRegistry(path, { ignoredMissing: nextIgnored })
    recordFileHistory(path, nextIgnored ? 'missing-ignored' : 'missing-restored', nextIgnored
        ? (store.locales === 'zh' ? '忽略缺失提醒' : 'Missing-file reminder ignored')
        : (store.locales === 'zh' ? '恢复缺失提醒' : 'Missing-file reminder restored'))
}

/** 将缺失的旧路径重新关联到用户选中的文件；自动复制到知识库根目录以保持工作区可携带。 */
const relinkMissingFile = async (oldPath: string) => {
    const zh = store.locales === 'zh'
    if (!store.root) return
    markKbSelfWrite(60000)
    const chosen = await getPlatform().dialog.pickFile({
        properties: ['openFile'],
    }).catch(() => null)
    if (!chosen) return
    let newPath = String(chosen)
    try {
        const bytes = await getPlatform().fs.readBinary(newPath)
        if (!bytes) throw new Error(zh ? '无法读取所选文件' : 'Cannot read selected file')
        if (!kbPathInsideRoot(store.root, newPath)) {
            const copied = await getPlatform().fs.copyFile(newPath, store.root)
            if (!copied?.success || !(copied.newPath || copied.path)) throw new Error(copied?.error || 'copy failed')
            newPath = String(copied.newPath || copied.path)
            await refreshFileListPreservingState()
        }
        if (!(files.value as any[]).some((f: any) => kbFileKey(f.path) === kbFileKey(newPath))) {
            await refreshFileListPreservingState()
        }
        const oldKey = kbFileKey(oldPath)
        const newKey = kbFileKey(newPath)
        if (oldKey === newKey) {
            // 文件回到原位：只需恢复提醒状态。
            patchFileRegistry(oldPath, { ignoredMissing: false })
            ElMessage.success(zh ? '文件已回到原位置，关联保持有效' : 'File is back at its original path')
            return
        }
        let movedBlocks = 0
        for (const b of blocks.value as any[]) {
            if (kbFileKey(b.filePath) === oldKey) { b.filePath = newPath; b.path = newPath; movedBlocks++ }
        }
        for (const mapRef of [fileSummaries, fileIndex]) {
            const map = mapRef.value as Map<string, any>
            for (const k of Array.from(map.keys())) {
                if (kbFileKey(k) === oldKey) {
                    const value = map.get(k)
                    map.delete(k)
                    map.set(newPath, value)
                }
            }
        }
        const manifest = buildManifest.value || {}
        const oldManifestKey = Object.keys(manifest).find((k) => kbFileKey(k) === oldKey)
        if (oldManifestKey) {
            const oldEntry = manifest[oldManifestKey]
            delete manifest[oldManifestKey]
            manifest[newPath] = { ...oldEntry, hash: undefined }
        }
        let movedEntities = 0
        for (const e of globalEntities.value.values()) {
            const filesList: string[] = (e as any).associatedFiles || []
            if (filesList.some((p) => kbFileKey(p) === oldKey)) {
                ;(e as any).associatedFiles = Array.from(new Set(filesList.map((p) => kbFileKey(p) === oldKey ? newPath : p)))
                movedEntities++
            }
        }
        const oldRec = fileRegistry.value[oldKey]
        if (oldRec) {
            const next = { ...fileRegistry.value }
            delete next[oldKey]
            next[newKey] = {
                ...oldRec, ignoredMissing: false, updatedAt: Date.now(),
                history: appendKbFileHistory(oldRec, makeKbHistoryEvent('relinked', zh ? '重新定位到新路径' : 'Relinked to a new path', { fromPath: oldPath, toPath: newPath })),
            }
            fileRegistry.value = next
        } else {
            patchFileRegistry(newPath, { ignoredMissing: false })
            recordFileHistory(newPath, 'relinked', zh ? '重新定位到新路径' : 'Relinked to a new path', { fromPath: oldPath, toPath: newPath })
        }
        // 把深层引用（问题 srcFilePath、实体证据 filePath、关系证据等）一并改为新路径
        const relinkMappings: KbPathMapping[] = [{ oldPath, newPath }]
        replaceKbPathStringsDeep(blocks.value, relinkMappings)
        replaceKbPathStringsDeep(questionBank.value, relinkMappings)
        replaceKbPathStringsDeep(communityReports.value, relinkMappings)
        replaceKbPathStringsDeep(testCases.value, relinkMappings)
        for (const e of globalEntities.value.values()) replaceKbPathStringsDeep(e, relinkMappings)
        for (const r of globalRelations.value.values()) replaceKbPathStringsDeep(r, relinkMappings)
        updateOntologyViewer()
        updateEntityCards()
        fileChanges.value = { added: [], modified: [], deleted: [] }
        kb_state.value = zh ? `已重新定位：${kbFileBaseName(oldPath)} → ${kbFileBaseName(newPath)}，更新 ${movedBlocks} 个切片、${movedEntities} 个实体关联` : `Relinked ${kbFileBaseName(oldPath)} → ${kbFileBaseName(newPath)} (${movedBlocks} slices, ${movedEntities} entities)`
        ElMessage.success(kb_state.value)
        markKbSelfWrite(1500)
    } catch (e: any) {
        ElMessage.error(String(e?.message || e || (zh ? '重新定位失败' : 'Relink failed')))
    }
}

/**
 * 清理「缺失文件」相关的数据（需确认）：切片 / 问题 / 文件摘要 / 构建清单条目，
 * 并移除实体上对这些切片的关联引用（实体本身保留）。保存时不会自动执行。
 */
const cleanupMissingFiles = async () => {
    const zh = store.locales === 'zh'
    const missing = missingFiles.value
    if (missing.length === 0) {
        kb_state.value = zh ? '没有缺失文件需要清理' : 'No missing files to clean up'
        return
    }
    const missKeys = new Set(missing.map(normPathKey))
    const affectedBlocks = blocks.value.filter((b: any) => missKeys.has(normPathKey(b.filePath)))
    const affectedIds = new Set(affectedBlocks.map((b: any) => b.id))
    const affectedQuestions = questionBank.value.filter((q: any) =>
        (q.srcBlockId && affectedIds.has(q.srcBlockId)) ||
        (q.answerBlocks || []).some((r: any) => r?.blockId && affectedIds.has(r.blockId)))
    try {
        await ElMessageBox.confirm(
            zh
                ? `确定清理 ${missing.length} 个缺失文件（当前文件夹中已不存在）的相关数据吗？\n\n将移除：切片 ${affectedBlocks.length} 个、问题 ${affectedQuestions.length} 条、文件摘要与构建清单条目；实体上对这些切片的关联引用一并去除（实体本身保留）。此操作无法撤销。`
                : `Clean up data of ${missing.length} missing file(s)?\n\nRemoves ${affectedBlocks.length} slice(s), ${affectedQuestions.length} question(s), their file summaries and manifest entries; entity references to those slices are dropped (entities stay). This cannot be undone.`,
            zh ? '清理缺失文件' : 'Clean Up Missing Files',
            { type: 'warning', confirmButtonText: zh ? '清理' : 'Clean', cancelButtonText: zh ? '取消' : 'Cancel', closeOnClickModal: false },
        )
    } catch { return }

    blocks.value = blocks.value.filter((b: any) => !missKeys.has(normPathKey(b.filePath)))
    if (affectedQuestions.length) {
        const dropQ = new Set(affectedQuestions.map((q: any) => q.id))
        questionBank.value = questionBank.value.filter((q: any) => !dropQ.has(q.id))
    }
    for (const p of missing) {
        fileIndex.value.delete(p)
        fileSummaries.value.delete(p)
        delete buildManifest.value[p]
        const rk = kbFileKey(p)
        if (fileRegistry.value[rk]) {
            const next = { ...fileRegistry.value }
            delete next[rk]
            fileRegistry.value = next
        }
    }
    // 实体：去掉被删切片的关联引用（实体保留为孤立概念，避免推理结果凭空消失）
    for (const e of globalEntities.value.values()) {
        if (Array.isArray((e as any).associatedBlocks) && (e as any).associatedBlocks.length) {
            ;(e as any).associatedBlocks = (e as any).associatedBlocks.filter((id: string) => !affectedIds.has(id))
        }
    }
    updateOntologyViewer()
    updateEntityCards()
    scheduleRefreshAtlas(0)
    fileChanges.value = { added: [], modified: [], deleted: [] }
    kb_state.value = zh
        ? `已清理 ${missing.length} 个缺失文件：切片 -${affectedBlocks.length}、问题 -${affectedQuestions.length}`
        : `Cleaned ${missing.length} missing file(s): -${affectedBlocks.length} slices, -${affectedQuestions.length} questions`
}

/** 判断当前文件夹内是否存在有效的知识库基准（buildManifest 中有属于本文件夹的文件记录） */
const hasManifestUnderRoot = (): boolean => {
    if (!store.root || !buildManifest.value) return false
    const rootNorm = String(store.root).replace(/\\/g, '/').replace(/\/+$/, '')
    return Object.keys(buildManifest.value)
        .some((p) => String(p).replace(/\\/g, '/').startsWith(rootNorm + '/'))
}

/** 「文件」标签页进入/文件列表就绪时：检测一次磁盘文件变更并刷新文件行徽标（新增/修改/删除）。
 *  无有效知识库基准（从未加载 .kb 或基准属于其它文件夹）时，先把当前 .md 列表登记为基准，
 *  避免首次浏览误把所有文件标成「新增」；此后磁盘有增/删/改，再次进入即可被检出。 */
const checkFileChangesOnFileView = async () => {
    if (!store.root || incrementalRunning.value) return
    if (!hasManifestUnderRoot()) {
        await refreshBuildManifest()
        fileChanges.value = { added: [], modified: [], deleted: [] }
        return
    }
    await detectFileChanges()
}

// ==================== 统一处理面板（问答 → 处理） ====================
const wikiCompileRunning = ref(false)
const wikiCompileDetail = ref('')
const currentLiveProcessing = computed(() => getKbProcessingStatus(processingStatusPath.value))
const processEffectiveState = computed(() => effectiveKbJobState(currentLiveProcessing.value, processingNoticeNow.value))

/** 当前任务是否正在运行或暂停；有任务时处理面板禁用新的启动操作。 */
const processingBusy = computed(() => {
    const state = processEffectiveState.value
    return !!(fullPipelineRunning.value || incrementalRunning.value || ingestRunning.value || questionReviewRunning.value || wikiCompileRunning.value
        || normalizeState.value.converting
        || extractProgress.value.isRunning || extractProgress.value.isPaused
        || buildProgress.value.isRunning || buildProgress.value.isPaused
        || reportProgress.value.isRunning || reportProgress.value.isPaused
        || prepState.active
        || state === 'queued' || state === 'running' || state === 'finalizing' || state === 'paused')
})

const processCanPause = computed(() =>
    (extractProgress.value.isRunning && !extractProgress.value.isPaused)
    || (buildProgress.value.isRunning && !buildProgress.value.isPaused)
    || (reportProgress.value.isRunning && !reportProgress.value.isPaused))
const processCanResume = computed(() =>
    extractProgress.value.isPaused || buildProgress.value.isPaused || reportProgress.value.isPaused)
const processCanStop = computed(() => processCanPause.value || processCanResume.value)

/** 处理计划的静态部分：根据当前数据判断哪些阶段缺失或受变更影响。 */
const processPanelStages = computed<KbProcessStageView[]>(() => {
    const zh = store.locales === 'zh'
    const mdFiles = files.value.filter((f: any) => (f.extension || '').toLowerCase() === '.md')
    const hasChanges = fileChangeTotal.value > 0
    const entityCount = globalEntities.value.size
    const communityCount = communityResult.value
        ? Number(communityResult.value.count) || 0
        : Number(currentProcessingSummary.value.communityCount) || 0
    const reportCount = communityReports.value.length
    const activeQuestionCount = questionBank.value.filter((q: any) => q.status !== 'merged' && (q.text || q.question)).length
    const missingVectors = Math.max(0, blocks.value.length - vectorCoverageCount.value)
    const missingQuestions = missingQuestionBlockCount.value
    const ontologyNeeded = blocks.value.length > 0 && (entityCount === 0 || hasChanges)
    const communityNeeded = blocks.value.length > 0 && (entityCount === 0 || communityCount === 0 || hasChanges)
    const reportNeeded = blocks.value.length > 0 && (entityCount === 0 || communityCount === 0 || hasChanges || reportCount < communityCount)
    const base: KbProcessStageView[] = [
        {
            key: 'convert',
            label: zh ? '文件转化' : 'Convert',
            icon: 'fa-file-code-o',
            state: normalizeState.value.converting ? 'running' : normalizeState.value.missing > 0 ? 'needed' : normalizeState.value.total > 0 ? 'done' : 'skipped',
            detail: normalizeState.value.converting
                ? (normalizeState.value.convertingText || (zh ? '正在转化…' : 'Converting…'))
                : normalizeState.value.missing > 0
                ? (zh ? `${normalizeState.value.missing} 个文件待转换` : `${normalizeState.value.missing} file(s) to convert`)
                : normalizeState.value.total > 0
                    ? (zh ? `${normalizeState.value.total} 个文件已规范化` : `${normalizeState.value.total} file(s) normalized`)
                    : (zh ? '没有待转化的 PDF/Word/图片/音频' : 'No PDF/Word/image/audio to convert'),
            view: 'file',
            canRun: normalizeState.value.missing > 0,
        },
        {
            key: 'slice',
            label: zh ? '切片' : 'Slice',
            icon: 'fa-scissors',
            state: mdFiles.length === 0 && blocks.value.length === 0 ? 'skipped' : (!isSliced.value || hasChanges) ? 'needed' : 'done',
            detail: mdFiles.length === 0 && blocks.value.length === 0
                ? (zh ? '还没有可切片的 Markdown 文档' : 'No Markdown documents to slice')
                : !isSliced.value
                    ? (zh ? `${mdFiles.length} 个文档待切分` : `${mdFiles.length} document(s) to slice`)
                    : hasChanges
                        ? (zh ? `${fileChangeTotal.value} 个文件变更待处理` : `${fileChangeTotal.value} file change(s) pending`)
                        : (zh ? `${blocks.value.length} 个切片` : `${blocks.value.length} slices`),
            view: 'slice',
            canRun: mdFiles.length > 0,
        },
        {
            key: 'embed',
            label: zh ? '向量化' : 'Embed',
            icon: 'fa-cube',
            state: blocks.value.length === 0 ? 'skipped' : missingVectors > 0 ? 'needed' : 'done',
            detail: blocks.value.length === 0
                ? (zh ? '先完成切片' : 'Slice first')
                : missingVectors > 0
                    ? (zh ? `${missingVectors} 个切片待向量化` : `${missingVectors} slice(s) need embedding`)
                    : (zh ? `${blocks.value.length} 个切片已向量化` : `${blocks.value.length} slice(s) embedded`),
            view: 'slice',
            canRun: blocks.value.length > 0,
        },
        {
            key: 'questions',
            label: zh ? '题目推理' : 'Questions',
            icon: 'fa-question-circle-o',
            state: blocks.value.length === 0 ? 'skipped' : missingQuestions > 0 ? 'needed' : 'done',
            detail: blocks.value.length === 0
                ? (zh ? '先完成切片' : 'Slice first')
                : missingQuestions > 0
                    ? (zh ? `${missingQuestions} 个切片待抽题` : `${missingQuestions} slice(s) have no questions`)
                    : (zh ? `${activeQuestionCount} 条问题` : `${activeQuestionCount} question(s)`),
            view: 'question',
            canRun: blocks.value.length > 0,
        },
        {
            key: 'review',
            label: zh ? '独立性审核' : 'Independence review',
            icon: 'fa-balance-scale',
            state: questionReviewRunning.value ? 'running' : questionReviewStatus.value ? 'done' : 'optional',
            detail: questionReviewRunning.value
                ? (questionReviewStatus.value || (zh ? '正在审核…' : 'Reviewing…'))
                : questionReviewStatus.value
                    ? questionReviewStatus.value
                    : questionBadCount.value > 0
                        ? (zh ? `${questionBadCount.value} 个问题被标记为不适合独立作答` : `${questionBadCount.value} question(s) flagged as not independently answerable`)
                        : (zh ? '可选检查：在题库页运行，结果仅本次会话有效' : 'Optional check in Question bank; results are session-only'),
            view: 'question',
            canRun: false,
        },
        {
            key: 'ontology',
            label: zh ? '实体抽取' : 'Ontology',
            icon: 'fa-eercast',
            state: blocks.value.length === 0 ? 'skipped' : ontologyNeeded ? 'needed' : 'done',
            detail: blocks.value.length === 0
                ? (zh ? '先完成切片' : 'Slice first')
                : entityCount === 0
                    ? (zh ? '尚未构建实体与关系' : 'No entities or relations yet')
                    : hasChanges
                        ? (zh ? '随文件变更增量提取' : 'Incremental update for changed files')
                        : (zh ? `${entityCount} 个实体` : `${entityCount} entities`),
            view: 'ontology',
            canRun: blocks.value.length > 0,
        },
        {
            key: 'communities',
            label: zh ? '社区检测' : 'Communities',
            icon: 'fa-sitemap',
            state: blocks.value.length === 0 ? 'skipped' : communityNeeded ? 'needed' : 'done',
            detail: blocks.value.length === 0
                ? (zh ? '先完成切片' : 'Slice first')
                : entityCount === 0
                    ? (zh ? '待实体构建完成后检测' : 'Runs after ontology')
                    : communityCount === 0
                        ? (zh ? '尚未检测社区' : 'Not detected yet')
                        : hasChanges
                            ? (zh ? '随变更重新检测' : 'Re-run for changed content')
                            : (zh ? `${communityCount} 个社区` : `${communityCount} communities`),
            view: 'ontology',
            canRun: entityCount > 0,
        },
        {
            key: 'reports',
            label: zh ? '社区报告' : 'Community reports',
            icon: 'fa-file-text-o',
            state: blocks.value.length === 0 ? 'skipped' : reportNeeded ? 'needed' : 'done',
            detail: blocks.value.length === 0
                ? (zh ? '先完成切片' : 'Slice first')
                : entityCount === 0 || communityCount === 0
                    ? (zh ? '待社区检测完成后生成' : 'Runs after communities')
                    : reportNeeded
                        ? (zh ? `已生成 ${reportCount} / ${communityCount} 份；未变社区会复用` : `${reportCount} / ${communityCount} generated; unchanged communities are reused`)
                        : (zh ? `${reportCount} 份报告` : `${reportCount} report(s)`),
            view: 'ontology',
            canRun: communityCount > 0,
        },
        {
            key: 'wiki',
            label: zh ? '知识 Wiki 编译' : 'Wiki compile',
            icon: 'fa-wikipedia-w',
            state: wikiCompileRunning.value
                ? 'running'
                : wikiMissingPages.value.length > 0
                    ? 'optional'
                    : (wikiAutoPages.value.some((page) => page.citations.length > 0) ? 'done' : 'skipped'),
            detail: wikiCompileRunning.value
                ? (wikiCompileDetail.value || (zh ? '正在编译 Wiki 页面…' : 'Compiling Wiki pages…'))
                : wikiMissingPages.value.length > 0
                    ? (zh
                        ? `${wikiMissingPages.value.length} 页尚未生成，可单独编译；已有 Wiki 页不会重算`
                        : `${wikiMissingPages.value.length} page(s) not generated yet; compile separately; existing pages are not regenerated`)
                    : wikiAutoPages.value.some((page) => page.citations.length > 0)
                        ? (zh
                            ? `所有可编译的 Wiki 页面均已生成${wikiNoSourceCount.value ? `；另有 ${wikiNoSourceCount.value} 页没有可回查的原文依据` : ''}`
                            : `All compilable Wiki pages are generated${wikiNoSourceCount.value ? `; ${wikiNoSourceCount.value} page(s) have no traceable source excerpts` : ''}`)
                        : (zh ? '暂无可编译的引用页面' : 'No cited pages to compile'),
            view: 'wiki',
            canRun: wikiMissingPages.value.length > 0,
            actionLabel: zh ? '编译未生成' : 'Compile missing',
        },
    ]

    // 任务进行中：用实时阶段状态覆盖静态推断（暂停中的阶段也如实显示）
    const live = currentLiveProcessing.value
    const liveState = processEffectiveState.value
    const useLive = !!live && !!liveState && !['completed', 'cancelled'].includes(liveState)
    const pausedNow = processCanResume.value || liveState === 'paused'
    return base.map((stage) => {
        const item = { ...stage }
        if (questionReviewRunning.value && item.key === 'review') item.state = 'running'
        if (!useLive) return item
        const liveStage = live?.stages?.find((s) => s.key === item.key)
        if (!liveStage) return item
        if (liveStage.state === 'running') item.state = pausedNow && live?.currentStage === item.key ? 'paused' : 'running'
        else if (liveStage.state === 'failed') item.state = 'failed'
        else if (liveStage.state === 'done' && item.state !== 'optional') item.state = 'done'
        if (liveStage.detail && ['running', 'failed', 'paused'].includes(item.state)) item.detail = liveStage.detail
        return item
    })
})

const processPanelQueuedCount = computed(() => processPanelStages.value.filter((stage) => stage.state === 'needed').length)

const processPanelStats = computed<KbProcessStatView[]>(() => {
    const zh = store.locales === 'zh'
    const activeQuestionCount = questionBank.value.filter((q: any) => q.status !== 'merged' && (q.text || q.question)).length
    const communityCount = communityResult.value
        ? Number(communityResult.value.count) || 0
        : Number(currentProcessingSummary.value.communityCount) || 0
    const missingVectors = Math.max(0, blocks.value.length - vectorCoverageCount.value)
    const missingQuestions = missingQuestionBlockCount.value
    return [
        { key: 'files', icon: 'fa-folder-o', label: zh ? '文件' : 'Files', value: files.value.length, hint: zh ? '当前工作区文件数' : 'Files in the workspace' },
        { key: 'slices', icon: 'fa-file-text-o', label: zh ? '切片' : 'Slices', value: blocks.value.length, hint: zh ? '当前知识库切片数' : 'Slices in the knowledge base' },
        {
            key: 'vectors', icon: 'fa-cube', label: zh ? '已向量化' : 'Embedded',
            value: `${vectorCoverageCount.value}/${blocks.value.length}`,
            tone: blocks.value.length > 0 && missingVectors > 0 ? 'warn' : blocks.value.length > 0 ? 'ok' : 'idle',
            hint: zh ? `已向量化 ${vectorCoverageCount.value} 个切片` : `${vectorCoverageCount.value} embedded slices`,
        },
        {
            key: 'questions', icon: 'fa-question-circle-o', label: zh ? '问题' : 'Questions',
            value: activeQuestionCount,
            tone: blocks.value.length > 0 && missingQuestions > 0 ? 'warn' : activeQuestionCount > 0 ? 'ok' : 'idle',
            hint: zh ? `还有 ${missingQuestions} 个切片没有已推理问题` : `${missingQuestions} slice(s) without reasoned questions`,
        },
        { key: 'entities', icon: 'fa-cubes', label: zh ? '实体' : 'Entities', value: globalEntities.value.size, hint: zh ? '本体中的实体数量' : 'Entities in the ontology' },
        { key: 'communities', icon: 'fa-sitemap', label: zh ? '社区' : 'Communities', value: communityCount, hint: zh ? '社区检测结果' : 'Detected communities' },
        { key: 'reports', icon: 'fa-file-text-o', label: zh ? '报告' : 'Reports', value: communityReports.value.length, hint: zh ? '社区报告数量' : 'Community reports' },
    ]
})

const processPanelJob = computed<KbProcessJobView | null>(() => {
    const zh = store.locales === 'zh'
    const live = currentLiveProcessing.value
    const state = processEffectiveState.value
    const label = (cn: string, en: string) => zh ? cn : en
    // 以本地暂停标记为准：状态上报可能晚一拍，避免标题显示「处理中」而按钮已是「继续」。
    if (processCanResume.value) {
        return {
            tone: 'warn', icon: 'fa-pause-circle',
            title: label('已暂停', 'Paused'),
            detail: live?.currentLabel || live?.detail || label('点击「继续」恢复处理', 'Resume to continue'),
            at: live?.updatedAt,
        }
    }
    if (questionReviewRunning.value && !incrementalRunning.value && !fullPipelineRunning.value && !prepState.active) {
        return {
            tone: 'busy', icon: 'fa-spinner fa-spin',
            title: label('独立性审核', 'Independence review'),
            detail: questionReviewStatus.value || label('正在审核题库…', 'Reviewing the question bank…'),
            at: live?.updatedAt,
        }
    }
    if (wikiCompileRunning.value && !incrementalRunning.value && !fullPipelineRunning.value) {
        return {
            tone: 'busy', icon: 'fa-spinner fa-spin',
            title: label('Wiki 编译', 'Wiki compile'),
            detail: wikiCompileDetail.value || label('正在编译 Wiki 页面…', 'Compiling Wiki pages…'),
            at: live?.updatedAt,
        }
    }
    if (live && state) {
        const base = { progress: live.progress, at: live.finishedAt || live.updatedAt }
        if (state === 'queued') return { ...base, tone: 'busy', icon: 'fa-clock-o', title: label('排队中', 'Queued'), detail: live.currentLabel || live.detail || '' }
        if (state === 'running') return { ...base, tone: 'busy', icon: 'fa-spinner fa-spin', title: label('正在处理', 'Processing'), detail: live.currentLabel || live.detail || '' }
        if (state === 'finalizing') return { ...base, tone: 'busy', icon: 'fa-spinner fa-spin', title: label('收尾中', 'Finalizing'), detail: live.currentLabel || live.detail || '' }
        if (state === 'paused') return { ...base, tone: 'warn', icon: 'fa-pause-circle', title: label('已暂停', 'Paused'), detail: live.currentLabel || live.detail || '' }
        if (state === 'failed') return { ...base, tone: 'error', icon: 'fa-exclamation-circle', title: label('处理失败', 'Processing failed'), detail: live.error || live.currentLabel || live.detail || '' }
        if (state === 'stalled') return {
            ...base, tone: 'error', icon: 'fa-exclamation-triangle',
            title: label('疑似卡住', 'May be stuck'),
            detail: live.error === 'INTERRUPTED' ? label('上次处理因页面刷新或应用重启而中断', 'The last run was interrupted by a refresh or restart') : (live.error || live.detail || ''),
        }
        if (state === 'cancelled') return { ...base, tone: 'warn', icon: 'fa-stop-circle', title: label('已停止', 'Stopped'), detail: live.currentLabel || live.detail || '' }
        if (state === 'completed') {
            return {
                ...base, tone: 'ok', icon: 'fa-check-circle',
                title: processPanelQueuedCount.value > 0 ? label('上次处理完成，仍有待处理内容', 'Last run completed, more work is pending') : label('已是最新', 'Up to date'),
                detail: live.currentLabel ? `${live.currentLabel} · ${live.detail || ''}`.trim() : (live.detail || ''),
            }
        }
    }
    if (processingBusy.value) return { tone: 'busy', icon: 'fa-spinner fa-spin', title: label('正在处理', 'Processing'), detail: '' }
    if (!store.root) return { tone: 'idle', icon: 'fa-folder-o', title: label('尚未选择知识库', 'No knowledge base selected'), detail: label('先在顶部选择工作区', 'Choose a workspace at the top') }
    if (files.value.length === 0) return { tone: 'idle', icon: 'fa-folder-open-o', title: label('还没有文件', 'No files yet'), detail: label('导入或放入资料后再处理', 'Add documents before processing') }
    if (processPanelQueuedCount.value > 0) {
        return { tone: 'warn', icon: 'fa-info-circle', title: label('有待处理内容', 'Needs processing'), detail: label(`${processPanelQueuedCount.value} 个阶段需要处理`, `${processPanelQueuedCount.value} stage(s) need work`) }
    }
    return { tone: 'ok', icon: 'fa-check-circle', title: label('已是最新', 'Up to date'), detail: label('所有处理阶段均已完成', 'All processing stages are complete') }
})

/** 重新检测文件变更与规范化状态，只更新处理面板，不改变知识库数据。 */
async function refreshProcessPlan(): Promise<void> {
    if (!store.root) return
    scanNormalizeStatus()
    scanSummaryStatus()
    if (incrementalRunning.value || prepState.active) return
    if (!hasManifestUnderRoot()) {
        fileChanges.value = { added: [], modified: [], deleted: [] }
        return
    }
    await detectFileChanges()
}

watch(() => viewMode.value, (mode) => {
    if (mode === 'process') void refreshProcessPlan()
}, { immediate: true })

async function runProcessKnowledge(): Promise<void> {
    if (processingBusy.value) return
    if (!store.root) { await openFolder(); return }
    await runIncrementalUpdate()
}

async function runProcessRebuild(): Promise<void> {
    if (processingBusy.value) return
    const zh = store.locales === 'zh'
    try {
        await ElMessageBox.confirm(
            zh
                ? '全部重跑会重新转化、切片、向量化、抽题、抽取实体并重生成社区报告，可能耗时并调用模型。继续？'
                : 'Rerunning all stages will re-run conversion, slicing, embeddings, questions, ontology and community reports, and may take time and model calls. Continue?',
            zh ? '重跑全部阶段' : 'Rerun all stages',
            { confirmButtonText: zh ? '开始重跑' : 'Rerun', cancelButtonText: zh ? '取消' : 'Cancel', type: 'warning' },
        )
    } catch { return }
    await runFullPipeline()
}

function pauseProcessWork(): void {
    if (extractProgress.value.isRunning && !extractProgress.value.isPaused) pauseExtract()
    else if (buildProgress.value.isRunning && !buildProgress.value.isPaused) pauseBuildOntology()
    else if (reportProgress.value.isRunning && !reportProgress.value.isPaused) pauseCommunityReports()
}

function resumeProcessWork(): void {
    if (processCanResume.value) void continuePendingWork()
}

function stopProcessWork(): void {
    if (extractProgress.value.isRunning || extractProgress.value.isPaused) stopExtract()
    else if (buildProgress.value.isRunning || buildProgress.value.isPaused) stopBuildOntology()
    else if (reportProgress.value.isRunning || reportProgress.value.isPaused) stopCommunityReports()
}

async function runProcessStage(key: string): Promise<void> {
    if (processingBusy.value) return
    try {
        if (key === 'convert') await normalizeFiles()
        else if (key === 'slice') await sliceOnly(true)
        else if (key === 'embed') await embedBlocks()
        else if (key === 'questions') await startExtract()
        else if (key === 'ontology') await startBuildOntology()
        else if (key === 'communities') detectCommunities()
        else if (key === 'reports') await generateCommunityReportsAction()
        else if (key === 'wiki') await compileMissingWikiPagesForProcessing()
        else return
        await refreshProcessPlan()
    } catch (e: any) {
        ElMessage.error(String(e?.message || e || (store.locales === 'zh' ? '处理失败' : 'Processing failed')))
    }
}

/** 只编译还没有生成过内容的 Wiki 页；处理面板的 Wiki 编译按钮使用这里，已有页面不会重算。 */
async function compileMissingWikiPagesForProcessing(onProgress?: (detail: string) => void) {
    wikiCompileRunning.value = true
    wikiCompileDetail.value = ''
    try {
        return await compileMissingKbWikiPages({
            kbKey: processingStatusPath.value,
            pages: wikiAutoPages.value,
            generateText: wikiGenerateText,
            zh: store.locales === 'zh',
            onProgress: (p) => {
                const msg = store.locales === 'zh'
                    ? `Wiki 编译 ${p.index}/${p.total}：${p.page.title}`
                    : `Wiki compile ${p.index}/${p.total}: ${p.page.title}`
                wikiCompileDetail.value = msg
                onProgress?.(msg)
            },
        })
    } finally {
        wikiCompileRunning.value = false
        wikiCompileDetail.value = ''
    }
}

function openProcessStageView(view: string): void {
    if (view === 'file' || view === 'slice' || view === 'question' || view === 'ontology' || view === 'card' || view === 'wiki') viewMode.value = view
}

/** 去抖调度：同一批事件（如进入文件页 + 文件列表加载完成）只合并执行一次检测 */
let fileViewCheckScheduled = false
const scheduleFileViewChangeCheck = () => {
    if (fileViewCheckScheduled) return
    fileViewCheckScheduled = true
    setTimeout(async () => {
        fileViewCheckScheduled = false
        try { await checkFileChangesOnFileView() }
        catch (e) { console.error('文件变更检测失败:', e) }
    }, 80)
}

/** 应用窗口重新获得焦点：若停在「文件」标签页则检测一次文件变更（外部改完文件切回可见徽标） */
const onWindowFocusFileCheck = () => {
    if (viewMode.value === 'file') scheduleFileViewChangeCheck()
}

/** 把 idCounters 推进到现有最大值（增量构建前调用，避免新 id 与已有冲突） */
const syncIdCountersToExisting = () => {
    let maxB = 0, maxE = 0, maxR = 0
    const parseNum = (id: string) => { const n = parseInt(String(id || '').replace(/^\D+/, '')); return isNaN(n) ? 0 : n }
    for (const b of blocks.value) maxB = Math.max(maxB, parseNum(b.id))
    for (const e of globalEntities.value.values()) maxE = Math.max(maxE, parseNum(e.id))
    for (const r of globalRelations.value.values()) maxR = Math.max(maxR, parseNum(r.id))
    idCounters = { block: maxB, entity: maxE, relation: maxR }
}

/** 清理被删除文件的本体关联（实体关联块/文件移除 → 孤立实体/关系删除） */
const cleanupOntologyForDeletedFiles = (deletedFiles: string[]) => {
    if (!deletedFiles.length) return
    const deletedSet = new Set(deletedFiles)
    const removedBlockIds = new Set<string>()
    for (const b of blocks.value) if (deletedSet.has(b.filePath)) removedBlockIds.add(b.id)
    for (const [key, entity] of globalEntities.value.entries()) {
        const before = entity.associatedBlocks.length
        entity.associatedBlocks = entity.associatedBlocks.filter((id: string) => !removedBlockIds.has(id))
        entity.associatedFiles = entity.associatedFiles.filter((p: string) => !deletedSet.has(p))
        if (entity.associatedBlocks.length !== before) globalEntities.value.set(key, entity)
    }
    for (const [, set] of entityToBlocksIndex.value) {
        for (const id of removedBlockIds) set.delete(id)
    }
    for (const [key, entity] of globalEntities.value.entries()) {
        if (entity.associatedBlocks.length === 0 && entity.associatedFiles.length === 0) {
            globalEntities.value.delete(key)
            entityToBlocksIndex.value.delete(key)
        }
    }
    const ids = new Set([...globalEntities.value.values()].map(e => e.id))
    for (const [key, rel] of globalRelations.value.entries()) {
        if (!ids.has(rel.source) || !ids.has(rel.target)) globalRelations.value.delete(key)
    }
}

/** 本体增量：只对变更文件做实体/关系抽取（复用 merge 函数，幂等） */
const incrementalExtractEntities = async (changedFiles: string[], deletedFiles: string[], onProgress?: (d: string) => void) => {
    cleanupOntologyForDeletedFiles(deletedFiles)
    syncIdCountersToExisting()
    for (let fi = 0; fi < changedFiles.length; fi++) {
        const filePath = changedFiles[fi]
        const fileBlocks = blocks.value.filter((b: any) => b.filePath === filePath)
        if (fileBlocks.length === 0) continue
        onProgress?.(`本体增量: ${fi + 1}/${changedFiles.length} ${filePath.split(/[\\/]/).pop()}`)
        const BATCH_SIZE = model.value.ontologyBatchSize || 8
        for (let i = 0; i < fileBlocks.length; i += BATCH_SIZE) {
            const batch = fileBlocks.slice(i, i + BATCH_SIZE)
            const batchContent = batch.map((b: any) => b.A).join('\n\n---\n\n')
            const batchResult = await extractOntologyFromBatch(batchContent, batch, getCurrentOntologyContext())
            if (batchResult.entities.length > 0) await mergeEntitiesToGlobal(batchResult.entities, filePath, batch)
            if (batchResult.relations.length > 0) await mergeRelationsToGlobal(batchResult.relations, filePath)
        }
    }
    updateOntologyViewer()
    updateEntityCards()
}

/** 社区稳定签名：排序后的成员实体 ID 集合的哈希（判断社区是否变化，不受 communityId 漂移影响） */
const communitySignature = (entityIds: string[]): string => {
    const sorted = [...entityIds].sort()
    let h = 5381
    for (const id of sorted) {
        for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) | 0
        h = (h * 31 + 7) | 0
    }
    return String(h >>> 0)
}

/** 社区报告增量：按稳定签名对比，只重生成受影响社区的报告，未变社区复用旧报告 */
const incrementalCommunityReports = async (onProgress?: (d: string) => void): Promise<{ generated: number; reused: number }> => {
    if (!communityResult.value || communityResult.value.count === 0) return { generated: 0, reused: 0 }
    const oldSignatureToReport = new Map<string, any>()
    for (const rep of communityReports.value) {
        if (rep.signature) oldSignatureToReport.set(rep.signature, rep)
    }
    const idToNameMap = new Map<string, string>()
    for (const [nameKey, entity] of globalEntities.value.entries()) idToNameMap.set(entity.id, nameKey)

    const comMap = communityResult.value.communities
    const totalComs = comMap.size
    let generated = 0, reused = 0
    const reports: any[] = []

    for (const [comId, entityIds] of comMap.entries()) {
        const sig = communitySignature(entityIds)
        const old = oldSignatureToReport.get(sig)
        if (old) { reports.push({ ...old, communityId: comId }); reused++; continue }
        generated++
        onProgress?.(`社区报告增量: 生成 ${generated} / 复用 ${reused}（${totalComs}）`)
        const entityNameKeys = entityIds.map(eid => idToNameMap.get(eid)).filter(Boolean) as string[]
        const entityNames = entityNameKeys.map(key => globalEntities.value.get(key)?.name).filter(Boolean) as string[]
        const contextText = collectCommunityContext(entityNameKeys, entityToBlocksIndex.value, blocks.value)
        const communityName = entityNames[0] || `社区${comId}`
        if (!contextText) {
            reports.push({ communityId: comId, title: communityName, summary: '', findings: [], rating: 5, signature: sig })
            continue
        }
        const prompt = buildCommunityReportPrompt({ communityName, entityNames, contextText, language: store.locales })
        let ok = false
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            if (attempt > 0) onProgress?.(`社区报告增量: 重试 ${comId}`)
            try {
                const content = await kbChat([{ role: 'user', content: prompt }])
                const parsed = safeParseLlmJson(content)
                if (!parsed) throw new Error('无法解析社区报告 JSON')
                reports.push({
                    communityId: comId, title: parsed.title || communityName, summary: parsed.summary || '',
                    findings: parsed.findings || [], rating: parsed.rating ?? 5, signature: sig,
                })
                ok = true
            } catch (e) {
                if (attempt === 1) {
                    console.error(`社区 ${comId} 报告增量生成失败:`, e)
                    reports.push({ communityId: comId, title: communityName, summary: '', findings: [], rating: 5, signature: sig })
                }
            }
        }
        communityReports.value = [...reports]
    }
    communityReports.value = reports
    return { generated, reused }
}

/**
 * 统一处理主流程（原增量更新）：
 * 转化 → 检测文件 → 切片 → 向量化 → 文件摘要 → 题库 → 本体 → 社区 → 报告。
 * 只处理缺失或受影响的阶段；首次处理、文件变更与断点补齐都走这一条流程。
 */
const runIncrementalUpdate = async () => {
    if (incrementalRunning.value) return
    if (!store.root) { ElMessage.warning(store.locales === 'zh' ? '请先选择知识库文件夹' : 'Select a KB folder first'); return }
    // 已加载的知识库来自其他文件夹时，不能拿当前工作区文件去重切，否则会误清空原切片。
    if (blocks.value.length > 0 && buildManifest.value && Object.keys(buildManifest.value).length > 0 && !hasManifestUnderRoot()) {
        const msg = store.locales === 'zh'
            ? '当前知识库的记录属于另一个文件夹，已跳过处理；请先切换回原工作区，或使用「全部重跑」明确处理当前文件夹。'
            : 'This knowledge base was built from another folder, so processing was skipped; switch back to its workspace or use Rerun all to process the current folder explicitly.'
        kb_state.value = msg
        ElMessage.warning(msg)
        return
    }
    incrementalRunning.value = true
    resetPrepState()
    prepState.active = true
    const zh = (s: string, e: string) => (store.locales === 'zh' ? s : e)
    prepState.steps = [
        { step: zh('转化文件', 'Convert'), status: 'pending', detail: '' },
        { step: zh('检测文件', 'Detect files'), status: 'pending', detail: '' },
        { step: zh('切片', 'Slice'), status: 'pending', detail: '' },
        { step: zh('向量化', 'Embed'), status: 'pending', detail: '' },
        { step: zh('文件摘要', 'File summary'), status: 'pending', detail: '' },
        { step: zh('问题提取', 'Questions'), status: 'pending', detail: '' },
        { step: zh('本体增量', 'Ontology'), status: 'pending', detail: '' },
        { step: zh('社区', 'Communities'), status: 'pending', detail: '' },
        { step: zh('报告增量', 'Reports'), status: 'pending', detail: '' },
    ]
    let currentStep = 0
    const updateStep = (index: number, status: 'pending' | 'running' | 'done' | 'error', detail = '') => {
        currentStep = index
        setPrepStep(index, status, detail)
    }
    try {
        // 0. 文件转化：PDF/Word/图片/音频先规范化为 Markdown
        updateStep(0, 'running', zh('正在检查需要规范化的文件…', 'Checking files to normalize…'))
        scanNormalizeStatus()
        const normalizeBefore = normalizeState.value.missing
        if (normalizeBefore > 0) {
            await normalizeFiles()
            const normalizeAfter = normalizeState.value.missing
            const converted = Math.max(0, normalizeBefore - normalizeAfter)
            if (converted === 0) {
                updateStep(0, 'error', zh('文件转化失败，请检查转换配置', 'Conversion failed; check the conversion settings'))
                throw new Error(zh('文件转化失败', 'File conversion failed'))
            }
            updateStep(0, 'done', zh(`已转化 ${converted} 个，剩余 ${normalizeAfter} 个待转换`, `Converted ${converted}, ${normalizeAfter} still pending`))
        } else {
            updateStep(0, 'done', zh('无需转化', 'Nothing to convert'))
        }

        // 1. 检测文件变更
        updateStep(1, 'running', zh('扫描文件...', 'Scanning files...'))
        const changes = await detectFileChanges()
        const changedFiles = [...changes.added, ...changes.modified]
        const mdFiles = files.value.filter((f: any) => (f.extension || '').toLowerCase() === '.md')
        const needsSlice = changedFiles.length > 0 || changes.deleted.length > 0 || (blocks.value.length === 0 && mdFiles.length > 0)
        const needsEmbed = blocks.value.length > 0 && (
            kbVectorStoreBacked.value
                ? blocks.value.length > vectorCoverageCount.value
                : blocks.value.some((b: any) => !(b.A_vector && b.A_vector.length))
        )
        const needsQuestions = blocks.value.length > 0 && missingQuestionBlockCount.value > 0
        const needsOntologyBuild = blocks.value.length > 0 && globalEntities.value.size === 0
        const knownCommunityCount = communityResult.value
            ? Number(communityResult.value.count) || 0
            : Number(currentProcessingSummary.value.communityCount) || 0
        const needsCommunityDetection = blocks.value.length > 0 && globalEntities.value.size > 0 && !communityResult.value && knownCommunityCount === 0
        const needsReports = knownCommunityCount > 0 && communityReports.value.length < knownCommunityCount
        const hasWork = needsSlice || needsEmbed || needsQuestions || needsOntologyBuild || needsCommunityDetection || needsReports
            || changedFiles.length > 0 || changes.deleted.length > 0
        updateStep(1, 'done', zh(`新增 ${changes.added.length} / 修改 ${changes.modified.length} / 删除 ${changes.deleted.length}`, `+${changes.added.length} ~${changes.modified.length} -${changes.deleted.length}`))
        if (!hasWork) {
            kb_state.value = zh('知识库已是最新，无需处理', 'Knowledge base is already up to date')
            return
        }

        // 2. 切片（重建全部 Markdown 切片，但复用内容未变切片的向量与问题）
        if (needsSlice) {
            updateStep(2, 'running', zh('重切变更文件...', 'Re-slicing changed files...'))
            await sliceOnly(true, (d) => updateStep(2, 'running', d))
            updateStep(2, 'done', zh(`切片完成：${blocks.value.length} 个`, `Sliced: ${blocks.value.length}`))
        } else {
            updateStep(2, 'done', zh('无切片变更', 'No slice change'))
        }

        // 3. 向量化：只补缺失切片；内容未变的切片沿用旧向量（切片后重新计算，首次构建同样适用）
        const embedPendingNow = blocks.value.length > 0 && (
            kbVectorStoreBacked.value
                ? blocks.value.length > vectorCoverageCount.value
                : blocks.value.some((b: any) => !(b.A_vector && b.A_vector.length))
        )
        if (embedPendingNow) {
            updateStep(3, 'running', zh(`正在补齐 ${Math.max(0, blocks.value.length - vectorCoverageCount.value)} 个切片向量…`, `Embedding ${Math.max(0, blocks.value.length - vectorCoverageCount.value)} slice(s)…`))
            await embedBlocks((d) => updateStep(3, 'running', d))
            if (kbVectorStoreBacked.value && blocks.value.every((b: any) => b.A_vector && b.A_vector.length)) {
                kbVectorStoreCount.value = blocks.value.length
            }
            const stillMissing = kbVectorStoreBacked.value
                ? blocks.value.length - vectorCoverageCount.value
                : blocks.value.filter((b: any) => !(b.A_vector && b.A_vector.length)).length
            if (stillMissing > 0) {
                updateStep(3, 'error', zh(`仍有 ${stillMissing} 个切片未向量化`, `${stillMissing} slice(s) still not embedded`))
                throw new Error(zh('向量化未完成，请检查嵌入模型', 'Embedding did not finish; check the embed model'))
            }
            updateStep(3, 'done', zh(`向量化完成：共 ${blocks.value.length} 个切片`, `Embedding done: ${blocks.value.length} slices`))
        } else {
            updateStep(3, 'done', zh('向量均已就绪', 'Embeddings ready'))
        }

        // 4. 文件摘要（summarize_file 原语，fileIndex 幂等增量）
        if (changedFiles.length > 0) {
            updateStep(4, 'running', zh('生成变更文件的摘要...', 'Summarizing changed files...'))
            const ingestCtx: IngestionContext = {
                blocks: blocks.value as any,
                config: { url: model.value.url, embed: model.value.embed, chat: model.value.chat, process: model.value.process, processPrompt: getConfiguredIngestPrompt('processPrompt') || model.value.processPrompt, fileSummaryPrompt: getConfiguredIngestPrompt('fileSummaryPrompt') || undefined, think: model.value.think },
                services: kbAi.buildIngestionServices(buildKbSpec(), {
                    // 推理摘要写回文件 frontmatter（持久化）
                    syncFileSummary: (fp: string, s: string) => syncFileSummaryToFrontmatter(fp, s),
                }),
                fileIndex: fileIndex.value as Map<string, any>,
                onProgress: (msg) => updateStep(4, 'running', msg),
                isCancelled: () => !incrementalRunning.value,
            }
            const fs = await summarizeFile(ingestCtx, {})
            updateStep(4, 'done', zh(`摘要：成功 ${fs.processed} / 失败 ${fs.failed}`, `Summary: ok ${fs.processed} / fail ${fs.failed}`))
        } else {
            updateStep(4, 'done', zh('无摘要变更', 'No summary change'))
        }

        // 5. 题库：只抽取还没有问题的切片（内容未变且 ID 保留的切片会跳过）
        if (blocks.value.length > 0 && missingQuestionBlockCount.value > 0) {
            updateStep(5, 'running', zh(`正在提取问题：${missingQuestionBlockCount.value} 个切片待处理…`, `Extracting questions for ${missingQuestionBlockCount.value} slice(s)…`))
            await startExtract()
            const left = missingQuestionBlockCount.value
            updateStep(5, 'done', left > 0
                ? zh(`问题提取完成，仍有 ${left} 个切片未产出问题`, `Extraction done, ${left} slice(s) still have no questions`)
                : zh(`题库已就绪：${questionBank.value.filter((q: any) => q.status !== 'merged' && (q.text || q.question)).length} 条`, `Question bank ready: ${questionBank.value.filter((q: any) => q.status !== 'merged' && (q.text || q.question)).length}`))
        } else {
            updateStep(5, 'done', zh('题库无需变更', 'No question change'))
        }

        // 6. 本体：空库构建；已有实体时只做变更文件的增量抽取与删除清理
        if (blocks.value.length > 0 && globalEntities.value.size === 0) {
            updateStep(6, 'running', zh('正在构建本体…', 'Building ontology…'))
            await startBuildOntology((d) => updateStep(6, 'running', d))
            updateStep(6, 'done', zh(`本体：${globalEntities.value.size} 实体`, `Ontology: ${globalEntities.value.size} entities`))
        } else if (blocks.value.length > 0 && (changedFiles.length > 0 || changes.deleted.length > 0)) {
            updateStep(6, 'running', zh('本体增量抽取与清理...', 'Incremental ontology...'))
            await incrementalExtractEntities(changedFiles, changes.deleted, (d) => updateStep(6, 'running', d))
            updateStep(6, 'done', zh(`本体：${globalEntities.value.size} 实体`, `Ontology: ${globalEntities.value.size} entities`))
        } else {
            updateStep(6, 'done', zh('无本体变更', 'No ontology change'))
        }

        // 7. 社区（全量重跑 Louvain，毫秒级）
        if (blocks.value.length > 0) {
            updateStep(7, 'running', zh('重跑社区检测...', 'Re-running communities...'))
            detectCommunities()
            updateStep(7, 'done', zh(`社区：${communityResult.value?.count ?? 0} 个`, `Communities: ${communityResult.value?.count ?? 0}`))
        } else {
            updateStep(7, 'done', zh('无切片，跳过社区', 'No slices; communities skipped'))
        }

        // 8. 报告增量
        if (communityResult.value && communityResult.value.count > 0) {
            updateStep(8, 'running', zh('社区报告增量更新...', 'Updating community reports...'))
            const r = await incrementalCommunityReports((d) => updateStep(8, 'running', d))
            updateStep(8, 'done', zh(`报告：生成 ${r.generated} / 复用 ${r.reused}`, `Reports: gen ${r.generated} / reuse ${r.reused}`))
        } else {
            updateStep(8, 'done', zh('无社区', 'No communities'))
        }

        await refreshBuildManifest()
        // 处理已应用：清除文件标签页的变更标记（新增/修改/删除已同步到知识库）
        fileChanges.value = { added: [], modified: [], deleted: [] }
        scanNormalizeStatus()
        scanSummaryStatus()
        try { scheduleRefreshAtlas(120) } catch (e) {}
        kb_state.value = zh('处理完成', 'Processing complete')
    } catch (error: any) {
        const message = String(error?.message || error || '')
        updateStep(currentStep, 'error', message || zh('处理失败', 'Processing failed'))
        console.error('知识库处理失败:', error)
        kb_state.value = zh(`处理中断：${message || '处理失败'}`, `Processing stopped: ${message || 'failed'}`)
    } finally {
        prepState.active = false
        incrementalRunning.value = false
        // 处理会重建切片/文件摘要，结束后刷新摘要状态
        scanSummaryStatus()
    }
}

/** 打开 KB 后自动检测：有变更 → prep-status-panel 展示并执行增量更新 */
const autoCheckIncremental = async () => {
    if (!store.root || !buildManifest.value || Object.keys(buildManifest.value).length === 0) return
    if (incrementalRunning.value) return
    // 知识库(.kb)来自其他文件夹（不在当前工作区）时，buildManifest 记录的是原文件夹的路径，
    // 与当前工作区文件无交集，增量比对必然全量"变更"。跳过自动更新，避免误触发整库重切片/重嵌入/重构建。
    const rootNorm = String(store.root).replace(/\\/g, '/').replace(/\/+$/, '')
    const manifestUnderRoot = Object.keys(buildManifest.value).some((p) =>
        String(p).replace(/\\/g, '/').startsWith(rootNorm + '/')
    )
    if (!manifestUnderRoot) return
    const changes = await detectFileChanges()
    const total = changes.added.length + changes.modified.length + changes.deleted.length
    if (total === 0) return

    // 打开/选择知识库后检测到更新：先提示用户，可选择「立即处理」或「跳过」
    // （避免打开旧知识库时自动触发切片/摘要/本体/社区报告等大量 LLM 处理）
    kb_state.value = store.locales === 'zh'
        ? `检测到 ${total} 个文件变更`
        : `${total} file changes detected`
    try {
        const action = await ElMessageBox.confirm(
            store.locales === 'zh'
                ? `检测到知识库更新：新增 ${changes.added.length} 个 / 修改 ${changes.modified.length} 个 / 删除 ${changes.deleted.length} 个文件。是否立即处理？`
                : `Knowledge base update detected: +${changes.added.length} added / ~${changes.modified.length} modified / -${changes.deleted.length} deleted. Process now?`,
            store.locales === 'zh' ? '知识库更新' : 'KB Update',
            {
                confirmButtonText: store.locales === 'zh' ? '立即处理' : 'Process',
                cancelButtonText: store.locales === 'zh' ? '跳过' : 'Skip',
                type: 'info',
                distinguishCancelAndClose: true,
            }
        )
        if (action !== 'confirm') {
            kb_state.value = store.locales === 'zh'
                ? '已跳过知识库更新处理，可在「问答 → 处理」面板中手动处理'
                : 'KB update skipped; process it manually from QA → Processing'
            return
        }
    } catch {
        // 用户点击右上角 X 关闭对话框 → 同样视为跳过
        kb_state.value = store.locales === 'zh'
            ? '已跳过知识库更新处理，可在「问答 → 处理」面板中手动处理'
            : 'KB update skipped; process it manually from QA → Processing'
        return
    }
    kb_state.value = store.locales === 'zh'
        ? `检测到 ${total} 个文件变更，正在处理...`
        : `${total} file changes detected, processing...`
    await runIncrementalUpdate()
}

/**
 * KB 模块四个策略问答（pipeline / agentic / hybrid / community）的统一入口：
 * ensureKbReady → 3.2 候选向量回填 → 构建 RetrievalContext → runStrategy → 统一回填切片分。
 * 各策略只保留自己的 UI 回调与结果渲染，避免四份「准备 + 检索」样板代码漂移。
 */
const runKbStrategy = async (
    strategyId: string,
    prompt: string,
    hooks: {
        onProgress?: (msg: string) => void
        onStream?: (chunk: string) => void
        onEvidence?: (evidence: any[]) => void
        onAgentStep?: (step: any) => void
    } = {},
): Promise<{ sr: any; started: () => boolean } | null> => {
    if (!prompt) return null
    if (!(await ensureKbReady())) return null
    if (!blocks.value.length) {
        ElMessage.warning(store.locales == 'zh' ? '请先加载知识库' : 'Please load the knowledge base first')
        return null
    }
    await hydrateKbVectorsForQuery(prompt)
    let streamStarted = false
    const sr = await runStrategy(strategyId, prompt, buildRetrievalContext(prompt), {
        onProgress: hooks.onProgress || ((msg: string) => { kb_state.value = msg }),
        onStream: hooks.onStream
            ? (chunk: string) => {
                if (!streamStarted) streamStarted = true
                hooks.onStream!(chunk)
            }
            : undefined,
        onEvidence: hooks.onEvidence,
        onAgentStep: hooks.onAgentStep,
    })
    for (let i = 0; i < blocks.value.length; i++) {
        blocks.value[i].p = sr?.scores?.get(blocks.value[i].id) || 0
    }
    blocks.value.sort((a: any, b: any) => (b.p || 0) - (a.p || 0))
    return { sr, started: () => streamStarted }
}

const pipelineChat = async function(strategyId: string, prompt: string, method: string = 'similarity') {
    result.value = store.locales == 'zh' ? "正在思考..." : 'Thinking...'
    
    const queryEmbeddings = await kbEmbed(prompt);
    const queryEmbedding = queryEmbeddings?.[0];
    
    try {
        // 统一入口：ensure/回填/跑策略/回填分数都在 runKbStrategy 里
        const run = await runKbStrategy(strategyId, prompt)
        if (!run) return false
        sr = run.sr
    } catch (err) {
        console.error('相似度计算失败:', err)
        for (let i = 0; i < blocks.value.length; i++) {
            if (blocks.value[i].A_vector && queryEmbedding) {
                try {
                    blocks.value[i].p = cosineSimilarity(queryEmbedding, blocks.value[i].A_vector)
                } catch (e) {
                    blocks.value[i].p = 0
                }
            } else {
                blocks.value[i].p = 0
            }
        }
        blocks.value.sort((a:any,b:any) => (b.p||0) - (a.p||0))
    }

    // 检索方法只剩 CS / CS(M)：MDS / MDS(M) / PCA 是降维可视化方法，不是检索度量，
    // 也不属于任何检索策略；旧 .kb 里保存的这些值统一按 CS 处理，避免用 2D 距离覆盖策略分。
    const searchMethod = String(model.value.searchMethod || 'CS') === 'CS(M)' ? 'CS(M)' : 'CS'
    if (searchMethod === 'CS(M)') {
        // 合并余弦：把切片向量与关联问题向量按 7:3 融合（无问题向量时退化为切片向量）。
        for (let i = 0; i < blocks.value.length; i++) {
            const vec = await mergedVectorFor(toRaw(blocks.value[i]) as any)
            blocks.value[i].p = vec && vec.length ? cosineSimilarity(queryEmbedding, vec) : 0
        }
    }
    
    blocks.value.sort((a: any, b: any) => b.p - a.p);
    
    let history = [];
    let content = prompt + ((store.locales == "zh") ? 
        '。请根据参考资料解决以上问题，如果不相关可以忽略后续资料。' : 
        '. Please solve the above problems based on the reference materials. If they are not relevant, you can ignore the subsequent materials.');
    let num = 0;
    
    blocks.value.forEach((b:any) => b.state = false);
    
    if(model.value.searchMode == "按数量"){
        for (let i = 0; i < Math.min(model.value.searchNum, blocks.value.length); i++) {
            content += "《" + blocks.value[i].label + "》：";
            content += blocks.value[i].A + "。";
            blocks.value[i].state = true;
            num++;
        }
    } else if(model.value.searchMode == "按匹配率"){
        // 匹配率模式以前对「所有 p ≥ 阈值」的切片无上限拼接：阈值被调低 / 用了降维分时
        // 可能把上千条切片全塞进 prompt（上下文爆掉、内存翻倍）。这里同时限条数与字符量。
        const maxByRatio = Math.max((Number(model.value.searchNum) || 5) * 3, 50)
        const maxChars = Math.max(20_000, Number(model.value.searchCharacter) || 0)
        let totalChars = content.length
        for (let i = 0; i < blocks.value.length; i++) {
            if (blocks.value[i].p < model.value.matchRatio) {
                break
            }
            if (num >= maxByRatio) break
            const blockContent = "《" + blocks.value[i].label + "》：";
            const body = blocks.value[i].A + "。";
            if (totalChars + blockContent.length + body.length > maxChars) break
            content += blockContent;
            content += body;
            totalChars += blockContent.length + body.length
            blocks.value[i].state = true;
            num++;
        }
    } else if(model.value.searchMode == "按字符"){
        let currentLength = content.length;
        for (let i = 0; i < blocks.value.length; i++) {
            const blockContent = "《" + blocks.value[i].label + "》：" + blocks.value[i].A + "。";
            if (currentLength + blockContent.length <= model.value.searchCharacter) {
                content += blockContent;
                currentLength += blockContent.length;
                blocks.value[i].state = true;
                num++;
            } else {
                break;
            }
        }
    }
    
    // 不要 console.log 整段 prompt：上千切片时它可能有几 MB，开着 DevTools 会长期持有这份字符串
    // （既污染控制台，也让内存峰值下不来）。

    if (viewMode.value === 'atlas') {
        if (atlasModuleRef.value) {
            setTimeout(() => {
                atlasModuleRef.value.refreshAtlas()
            }, 100)
        }
    }
    result.value = store.locales == 'zh' ? 
        `正在思考，查询到${num}个资料。` : 
        `Thinking and found ${num} pieces of data.`;

    // 收集当前问答的佐证切片（state=true 的被使用切片）
    const sliceEvidence = blocks.value
        .filter((b: any) => b.state)
        .slice(0, 10)
        .map((b: any) => ({
            id: b.id,
            label: b.label || '',
            filePath: b.filePath || '',
            content: b.A || '',
            score: b.p || 0,
            method: method
        }))

    // 推理路径佐证（多跳策略）排在前面，切片佐证跟在后面
    const pathEvidence = (sr?.meta?.paths || []).slice(0, 10).map((p: string, i: number) => ({
        id: `hop-path-${i}`,
        label: store.locales === 'zh' ? `推理路径 ${i + 1}` : `Path ${i + 1}`,
        filePath: '',
        content: p,
        score: 0,
        method: 'multiHop',
        reason: sr?.meta?.matchedEntities?.[0]
            ? (store.locales === 'zh' ? `从「${sr.meta.matchedEntities[0]}」出发` : `from "${sr.meta.matchedEntities[0]}"`)
            : ''
    }))
    // 异构路径佐证（方案C：实体 → 切片 → 文件）
    const heteroEvidence = (sr?.meta?.heteroPaths || []).slice(0, 10).map((p: string, i: number) => ({
        id: `hetero-path-${i}`,
        label: store.locales === 'zh' ? `异构路径 ${i + 1}` : `Hetero Path ${i + 1}`,
        filePath: '',
        content: p,
        score: 0,
        method: 'multiHop',
        reason: store.locales === 'zh' ? '实体 → 切片 → 文件' : 'entity → slice → file'
    }))
    currentEvidence.value = filterEvidenceTopK(method === 'multiHop' ? [...heteroEvidence, ...pathEvidence, ...sliceEvidence] : sliceEvidence, model.value.evidenceTopK)

    history.push({ role: 'user', content: content });
    result.value = "";
    await kbStreamChat(history, (chunk) => {
        result.value += chunk;
    }, { think: model.value.think });
    
    return true;

    /**
     * 「合并向量」：切片向量 + 关联问题向量的加权融合（7:3），无问题向量时原样返回切片向量。
     *
     * 为什么这样定义：方案 A 之后切片不再保存 Q_vector，旧 `computeMergedEmbeddings`
     * 直接返回 A_vector，导致 CS(M) 与 CS 完全等价——选项看起来“没用”。
     * 问题库的问题向量本来就通过 questionVectorsByBlock 关联到切片，这里用它做融合，
     * 既恢复 (M) 的语义，也复用「问题增强」通道，不额外发嵌入请求。
     */
    async function mergedVectorFor(block: any): Promise<number[] | null> {
        const base = toRaw(block?.A_vector) as number[] | undefined
        if (!base || !base.length) return null
        const qv = questionVectorsByBlockCache.value.get(String(block?.id ?? '')) || []
        if (!qv.length) return base
        const dim = base.length
        const acc = new Array<number>(dim).fill(0)
        let used = 0
        for (const v of qv.slice(0, 4)) {
            const vec = toRaw(v) as number[] | undefined
            if (!vec || vec.length !== dim) continue
            for (let j = 0; j < dim; j++) acc[j] += Number(vec[j] || 0)
            used++
        }
        if (!used) return base
        const out = new Array<number>(dim)
        for (let j = 0; j < dim; j++) out[j] = 0.7 * Number(base[j] || 0) + 0.3 * (acc[j] / used)
        // 归一化（余弦本身会归一，但保持向量在合理尺度，距离类方法也受益）
        let norm = 0
        for (let j = 0; j < dim; j++) norm += out[j] * out[j]
        norm = Math.sqrt(norm)
        if (norm > 1e-12) for (let j = 0; j < dim; j++) out[j] /= norm
        return out
    }
}

// 构造检索上下文（供策略框架 runStrategy 使用；适配器绑定当前模型/服务）
const buildRetrievalContext = (query: string): RetrievalContext => {
    const modelCfg = model.value
    return {
        query,
        // ⚠️ 必须 toRaw：blocks 是深响应式数组，直接把响应式代理交给向量点积会让每个元素读取
        // 都走 Proxy get + 依赖追踪（实测慢 200+ 倍，上千条切片时足以卡死主线程）。
        blocks: toRaw(blocks.value),
        entities: Array.from(globalEntities.value.values()).map((e: any) => ({
            id: e.id,
            name: e.name,
            type: e.nodeType,
            description: e.description,
        })),
        relations: Array.from(globalRelations.value.values()).map((r: any) => ({
            source: r.source,
            target: r.target,
            type: r.type,
        })),
        entityToBlocksIndex: entityToBlocksIndex.value,
        communityReports: communityReports.value,
        communityResult: communityResult.value as any,
        fileIndex: fileIndex.value as Map<string, any>,
        // 问题增强索引：问题库 → 关联切片（dense_score 的问题增强分 max 池化）
        questionVectorsByBlock: questionVectorsByBlockCache.value,
        config: {
            url: modelCfg.url,
            // 评测用嵌入模型优先（与 buildKbSpec/向量化用的模型保持一致）
            embed: effectiveEmbedModel(),
            chat: modelCfg.chat,
            process: modelCfg.process,
            locale: store.locales,
            summaryWeight: modelCfg.summaryWeight ?? 0.7,
            bm25Enabled: modelCfg.bm25Enabled || false,
            bm25Weight: modelCfg.bm25Weight || 0.3,
            bm25K1: modelCfg.bm25K1,
            bm25B: modelCfg.bm25B,
            searchNum: modelCfg.searchNum || 5,
            think: modelCfg.think,
            // 实体链接 LLM 兜底开关（关闭后本体增强只用嵌入模型，避免每轮查询换载对话模型）
            entityLinkLlm: modelCfg.entityLinkLlm !== false,
            agentSubQueryWeight: modelCfg.agentSubQueryWeight ?? 0.5,
            agentToolTopN: modelCfg.agentToolTopN ?? 15,
        },
        services: (() => {
            const base = kbAi.buildRetrievalServices(buildKbSpec(), { cosineSimilarity, computeBM25: computeBM25Score })
            const scorer = makeVectorDbSliceScorer(String(currentKbPath.value || lastLoadedKbPath || ''))
            return scorer ? { ...base, querySliceScores: scorer } : base
        })(),
    }
}

// ====== Agentic RAG（LLM 自主多轮检索，参照集群的 kb_search 方案） ======
/** Agentic 检索：LLM 自主路由检索原语（OAG-RAG，检索循环在策略框架 runStrategy('agentic') 内） */
/**
 * 3.2 的 `.kb` 不内联向量；KB 模块自己的策略检索（runStrategy 直接读 blocks[].A_vector）
 * 在检索前需要先把候选切片的向量从 `.kbdb` 补回内存，否则 dense_score 全 0。
 */
const hydrateKbVectorsForQuery = async (query: string): Promise<void> => {
    if (!query || !blocks.value.length) return
    if (blocks.value.some((b: any) => Array.isArray(b.A_vector) && b.A_vector.length)) return
    const kbPath = String(currentKbPath.value || lastLoadedKbPath || '')
    if (!kbPath) return
    try {
        const embs = await kbEmbed(query)
        const qv = embs?.[0]
        if (!qv?.length) return
        const n = Math.max(300, Number(model.value.searchNum || 5) * 40)
        const cnt = await hydrateBlockVectorsFromDb(kbPath, qv, blocks.value as any[], n)
        if (cnt) console.info(`[knowRAG] 已从 .kbdb 补回 ${cnt} 个候选切片向量`)
        // 3.2 的 .kb 不存 fileIndex/question 向量：用当前嵌入模型按需补一次（内存缓存）
        try {
            const filled = await ensureSideVectorsForStrategy(fileIndex.value as Map<string, any>, questionBank.value, buildKbSpec())
            if (filled.files || filled.questions) {
                console.info(`[knowRAG] 已补算旁路向量：文件 ${filled.files}、问题 ${filled.questions}`)
            }
        } catch (e) {
            console.warn('[knowRAG] 补算文件/问题向量失败（本次仅用切片向量）:', e)
        }
    } catch { /* 库不可用：保持原样（按 0 分处理） */ }
}

const agenticChat = async function(prompt: string) {
    if (!prompt) return
    result.value = store.locales == 'zh' ? '正在规划检索策略...' : 'Planning retrieval strategy...'
    currentEvidence.value = []
    agentSteps.value = []
    let streamStarted = false
    const run = await runKbStrategy('agentic', prompt, {
        onStream: (chunk: string) => {
            if (!streamStarted) { streamStarted = true; result.value = '' }
            result.value += chunk
        },
        onEvidence: (evidence: any[]) => { currentEvidence.value = pickTopKByScore(evidence, model.value.evidenceTopK) },
        onAgentStep: (step: any) => {
            // 每次工具调用都独立追加一条（支持同一轮内同一个工具被多次调用，如并行检索多个定义）；
            // running 追加新条目，done/error 从后往前回填最近一条同轮同工具仍为 running 的条目
            if (step.status === 'running') {
                agentSteps.value.push(step)
                return
            }
            for (let i = agentSteps.value.length - 1; i >= 0; i--) {
                const s = agentSteps.value[i]
                if (s.round === step.round && s.tool === step.tool && s.status === 'running') {
                    agentSteps.value[i] = step
                    return
                }
            }
            // 兜底：未找到对应 running 条目（异常顺序）时直接追加
            agentSteps.value.push(step)
        },
    })
    return !!run
}

// ====== 多路混合（hybrid）：确定性多通道召回 + 统一排序 ======
const hybridChat = async function(strategyId: string, prompt: string) {
    if (!prompt) return
    result.value = store.locales == 'zh' ? '正在多路召回...' : 'Multi-channel recall...'
    currentEvidence.value = []
    let streamStarted = false
    const run = await runKbStrategy(strategyId, prompt, {
        onStream: (chunk: string) => {
            if (!streamStarted) { streamStarted = true; result.value = '' }
            result.value += chunk
        },
        // hybrid 的证据已按原始问题统一重排，取全局分数 topK
        onEvidence: (evidence: any[]) => { currentEvidence.value = pickTopKByScore(evidence, model.value.evidenceTopK) },
    })
    if (!run) return
    // 兜底：流式未启动但已有答案（如无流式服务）
    if (!run.started() && run.sr?.answer) {
        result.value = run.sr.answer
    }
    return true
}



/**
 * 超大 .kb（>512MB，内联向量）流式迁移：
 * 主进程边读边把向量写进 .kbdb、把 .kb 重写成 3.2 瘦身版；原文件备份为 .legacy.bak。
 * 这样不会因为 V8 字符串上限而打不开。
 */
const migrateLegacyKb = async (pathOverride?: string) => {
    if (!pathOverride) showKbMenu.value = false
    const zh = store.locales === 'zh'
    let picked = String(pathOverride || '')
    if (!picked) {
        try {
            picked = String((await getPlatform().dialog.pickFile({
                filters: [{ name: zh ? '知识库' : 'Knowledge Base', extensions: ['kb'] }],
                properties: ['openFile'],
            } as any)) || '')
        } catch { return }
    }
    if (!picked) return
    kb_state.value = zh ? '正在流式迁移超大 .kb（向量写库 + 瘦身）…' : 'Streaming migration: vectors → .kbdb, shrinking .kb…'
    try {
        const res = await slimLegacyKb(picked)
        if (!res?.ok) {
            kb_state.value = zh ? `流式迁移失败：${res?.error || '未知错误'}` : `Streaming migration failed: ${res?.error || 'unknown'}`
            return
        }
        await scanKnowledgeBases()
        kb_state.value = zh
            ? `迁移完成：${res.blocks} 个切片 / ${res.vectors} 条向量，.kb ${formatVectorBytes(res.beforeBytes || 0)} → ${formatVectorBytes(res.afterBytes || 0)}（备份 ${res.backupPath}）`
            : `Migration done: ${res.blocks} blocks / ${res.vectors} vectors, .kb ${formatVectorBytes(res.beforeBytes || 0)} → ${formatVectorBytes(res.afterBytes || 0)} (backup ${res.backupPath})`
        ElMessage.success(zh ? '超大 .kb 已迁移，现在可以正常打开' : 'Large .kb migrated; it can be opened now')
    } catch (e: any) {
        kb_state.value = zh ? `流式迁移失败：${e?.message || e}` : `Streaming migration failed: ${e?.message || e}`
    }
}

const save = async function(opts?: { targetPath?: string }){
    const now = new Date();
    const timestamp = `${now.getFullYear()}-${(now.getMonth()+1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}_${now.getHours().toString().padStart(2, '0')}-${now.getMinutes().toString().padStart(2, '0')}-${now.getSeconds().toString().padStart(2, '0')}`;
    
    // 向量默认存 .kbdb：保存时自动写库并让 .kb 瘦身。
    // 只有用户明确关闭「自动写入向量库」时才回退为内联向量；保留显式旧配置的精简模式。
    const autoVectorDb = model.value.autoVectorDb !== false
    const persistVectors = model.value.saveVectors !== false || !autoVectorDb
    // 测试结果单独存侧车文件：<库名>.testdata.json（同一文件夹）。
    // 之前写进 .kb 会让一个 65 块的知识库膨胀到 68MB（实测 63% 是测试数据），
    // 打开/保存都变慢；分开后 .kb 只留切片与配置。
    const persistTestData = model.value.saveTestResults === true
    
    // 目标路径：传了 targetPath = 「保存当前版本」（覆盖，不弹命名框）；
    // 否则弹输入框（保存为新版本）。
    // 新结构：每个知识库一个文件夹 <root>/知识库/<名称>/<名称>.kb；学习记录同目录 <名称>.learning
    const explicitTarget = String(opts?.targetPath || '').trim().replace(/\\/g, '/')
    let kbFolderName = timestamp
    let kbFileName = `${timestamp}.kb`
    if (explicitTarget) {
        const parts = explicitTarget.split('/')
        kbFileName = parts.pop() || kbFileName
        kbFolderName = kbFileName.replace(/\.kb$/i, '')
    } else {
    try {
        const loadedPath = String(knowledgeBases.value[selectedKbIndex.value]?.path || '')
        const loadedName = loadedPath
            ? (loadedPath.replace(/\\/g, '/').split('/').pop() || '').replace(/\.kb$/i, '')
            : ''
        const { value } = await ElMessageBox.prompt(
            store.locales === 'zh' ? '请输入知识库名称：' : 'Enter knowledge base name:',
            store.locales === 'zh' ? '保存知识库' : 'Save Knowledge Base',
            {
                confirmButtonText: store.locales === 'zh' ? '保存' : 'Save',
                cancelButtonText: store.locales === 'zh' ? '取消' : 'Cancel',
                inputValue: loadedName,
                inputPlaceholder: store.locales === 'zh' ? '知识库名称' : 'KB name',
                inputValidator: (v: string) => {
                    if (!v || !v.trim()) return store.locales === 'zh' ? '名称不能为空' : 'Name is required'
                    return true
                }
            }
        )
        const name = (value || '').trim().replace(/\.kb$/i, '')
        if (name) kbFolderName = name.replace(/[\\/:*?"<>|]/g, '_')
        kbFileName = `${kbFolderName}.kb`
    } catch {
        return // 用户取消保存
    }
    }

    // 保存目标路径 + 向量库现状
    // - **自动写入**：只要当前内存里有向量（首次保存/重新向量化后），就自动建/更新 `.kbdb`，
    //   不再需要用户手动点「写入向量库」；
    // - 库里有「向量数 ≥ 切片数」时，`.kb` 直接写 3.2（不内联 A_vector，体积明显变小），
    //   检索默认走向量库；否则维持内联（缺向量的切片还没入库时不冒险瘦身）；
    // - 保存为新版本（目标没有 .kbdb、但当前库有）：把向量库一起"迁移"过去 —— 能从内存写到新库就写，
    //   内存里本来就没有向量（3.2 加载）时直接复制旧 .kbdb；
    // - 这一步也顺带解决了大库迁移：保存时直接从内存写 .kbdb，不需要先 JSON.parse 整个旧 .kb。
    const kbPath = explicitTarget || `${store.root}/知识库/${kbFolderName}/${kbFileName}`
    const kbDir = kbPath.slice(0, kbPath.lastIndexOf('/'))
    const wikiSourceKey = processingStatusPath.value || normalizeKbProcessingPath(kbPath)
    const wikiTargetKey = normalizeKbProcessingPath(kbPath)
    const kbdbName = kbdbPathOf(kbFileName)
    const sourceKbPath = String(lastLoadedKbPath || '')
    const isNewTarget = !!sourceKbPath && sourceKbPath.replace(/\\/g, '/') !== kbPath.replace(/\\/g, '/')
    let sourceDbInfo: KbVectorDbInfo | null = null
    if (isNewTarget) {
        try { sourceDbInfo = await getVectorDbInfo(sourceKbPath) } catch { sourceDbInfo = null }
    }
    let vectorDbInfo: KbVectorDbInfo | null = null
    try { vectorDbInfo = await getVectorDbInfo(kbPath) } catch { vectorDbInfo = null }
    const dbExists = !!vectorDbInfo?.exists
    // 换过嵌入模型：旧库向量与当前模型不可比，直接写库会污染索引 → 要求先重建
    if (dbExists && vectorDbInfo?.stats.model && model.value.embed && vectorDbInfo.stats.model !== model.value.embed) {
        kb_state.value = store.locales === 'zh'
            ? `嵌入模型已变更（库：${vectorDbInfo.stats.model}，当前：${model.value.embed}）：请先在「处理」面板点击「重建向量库」后再保存`
            : `Embed model changed (DB: ${vectorDbInfo.stats.model}, current: ${model.value.embed}); rebuild the vector DB before saving`
        ElMessage.warning(kb_state.value)
        return
    }
    const seedDbFromSource = !dbExists && !!sourceDbInfo?.exists
    // 精度变更只能通过「重建向量库」生效：已有库沿用原精度，避免 float32/int8 混写导致解码错乱
    const desiredQuant = model.value.vectorQuant === 'int8' ? 'int8' : 'float32'
    const existingQuant = String(vectorDbInfo?.stats.quant || 'float32')
    const writeQuant = dbExists || seedDbFromSource ? existingQuant : desiredQuant
    const vectorChunks = buildVectorChunks(blocks.value as any)
    // 有向量就自动写库（无需手动迁移）；库已存在时也总是同步（新增/变更增量写入）。
    // 「自动写入向量库」关掉后不再自动建新库，但已有库仍同步，避免 .kb 瘦身时丢向量。
    const shouldWriteDb = dbExists || seedDbFromSource || (autoVectorDb && vectorChunks.total > 0)
    let useDbAsSource = false
    let vectorDbWriteFailed = false
    if (shouldWriteDb) {
        try {
            if (vectorChunks.total > 0) {
                await upsertVectorChunks(kbPath, vectorChunks.chunks, {
                    model: model.value.embed,
                    dim: vectorDbInfo?.stats.dim || sourceDbInfo?.stats.dim || vectorChunks.dim || undefined,
                    quant: writeQuant,
                    onProgress: (done, total) => {
                        kb_state.value = store.locales === 'zh' ? `正在写入向量库 ${done}/${total}…` : `Writing vector DB ${done}/${total}…`
                    },
                })
            } else if (seedDbFromSource && sourceKbPath) {
                // 3.2 加载的旧库：内存里没有向量，直接把旧 .kbdb 复制到新版本目录
                const srcStem = sourceKbPath.replace(/\\/g, '/').replace(/\.kb$/i, '')
                await closeVectorDbHandle(sourceKbPath)
                await getPlatform().fs.copyFile(`${srcStem}.kbdb`, kbDir)
            }
            vectorDbInfo = await getVectorDbInfo(kbPath)
            // 文件级摘要向量也写进 .kbdb（3.2 的 .kb 不再内联它们）；带 hash，摘要未变则跳过
            const fileVecItems = [...fileIndex.value.entries()]
                .filter(([, e]: any) => Array.isArray(e?.vector) && e.vector.length > 0)
                .map(([file, e]: any) => ({ file: String(file), vector: e.vector as number[], hash: String(e?.contentHash || '') }))
            if (fileVecItems.length) {
                await upsertFileVectorsToDb(kbPath, fileVecItems, writeQuant)
            }
            // 清理已删除文件/切片的向量，避免 .kbdb 只增不减
            try {
                const blockIds = blocks.value.map((b: any) => String(b?.id ?? '')).filter(Boolean)
                const files = new Set<string>(fileIndex.value.keys())
                for (const b of blocks.value as any[]) {
                    const f = String(b?.filePath || b?.path || '')
                    if (f) files.add(f)
                }
                await reconcileVectorDb(kbPath, blockIds, [...files])
            } catch (e) {
                console.warn('[knowRAG] 清理向量库旧数据失败（不影响保存）:', e)
            }
        } catch (e) {
            // 写库失败就不瘦身：宁可 .kb 大一点，也不能让向量只存在内存里
            console.error('[knowRAG] 写入/迁移向量库失败，本次维持内联向量:', e)
            vectorDbWriteFailed = true
        }
        useDbAsSource = !vectorDbWriteFailed && !!vectorDbInfo?.exists
            && vectorDbInfo.stats.vectors > 0
            && vectorDbInfo.stats.vectors >= blocks.value.length
    }
    // 库存在但还不完整（例如刚加了新文件）→ 本次仍写内联，别把没入库的向量丢掉
    const writeInlineVectors = useDbAsSource ? false : (persistVectors || shouldWriteDb)
    // 3.2（向量在 .kbdb）时，文件摘要/文件索引/问题向量也一起不写进 .kb：
    // 这些通道在检索时会按需补算，留在 .kb 里会让文件白白大 1MB+（1103 就是 fileIndex 占 1MB）。
    const writeSideVectors = persistVectors && !useDbAsSource

    const fileSummaryData = {} as any
    fileSummaries.value.forEach((value: any, key: string) => {
        fileSummaryData[key] = {
            content: value.content,
            // 精简模式：文件摘要向量不落盘（检索时按需重新向量化）
            ...(writeSideVectors ? { vector: value.vector } : {})
        }
    })
    
    const fileIndexData = {} as any
    fileIndex.value.forEach((value: any, key: string) => {
        fileIndexData[key] = {
            content: value.content,
            // 精简模式：文件级摘要索引向量不落盘
            ...(writeSideVectors ? { vector: value.vector } : {}),
            contentHash: value.contentHash
        }
    })
    
    const extractProgressData = extractProgress.value.isPaused ? {
        currentIndex: extractProgress.value.currentIndex,
        totalCount: extractProgress.value.totalCount,
        startTime: extractProgress.value.startTime,
        isPaused: true
    } : (extractProgress.value.isRunning ? {
        currentIndex: extractProgress.value.currentIndex,
        totalCount: extractProgress.value.totalCount,
        startTime: extractProgress.value.startTime,
        isRunning: true
    } : null)
    
    const buildProgressData = (buildProgress.value.isPaused || buildProgress.value.isRunning) ? {
        currentBatchIndex: buildProgress.value.currentBatchIndex,
        totalBatches: buildProgress.value.totalBatches,
        currentFileIndex: buildProgress.value.currentFileIndex,
        totalFiles: buildProgress.value.totalFiles,
        currentBatchInFile: buildProgress.value.currentBatchInFile,
        totalBatchesInFile: buildProgress.value.totalBatchesInFile,
        startTime: buildProgress.value.startTime,
        isPaused: buildProgress.value.isPaused,
        isRunning: buildProgress.value.isRunning,
        savedOntologyState: {
            entities: Array.from(globalEntities.value.entries()).map(([key, entity]) => ({
                key: key,
                id: entity.id,
                name: entity.name,
                type: entity.type,
                ...((entity as any).typeCandidate ? { typeCandidate: (entity as any).typeCandidate } : {}),
                ...((entity as any).typeResolution ? { typeResolution: (entity as any).typeResolution } : {}),
                ...(Array.isArray(entity.facts) && entity.facts.length ? { facts: entity.facts } : {}),
                nodeType: entity.nodeType,
                layer: entity.layer,
                description: entity.description,
                associatedBlocks: entity.associatedBlocks,
                associatedFiles: entity.associatedFiles,
                ...knowledgeMetaOf(entity),
            })),
            relations: Array.from(globalRelations.value.entries()).map(([key, relation]) => ({
                key: key,
                id: relation.id,
                source: relation.source,
                target: relation.target,
                type: relation.type,
                layer: relation.layer,
                description: relation.description,
                sourceBlocks: relation.sourceBlocks,
                strength: relation.strength,
                ...knowledgeMetaOf(relation),
            })),
            entityToBlocksIndex: Array.from(entityToBlocksIndex.value.entries()).map(([entityName, blockIds]) => ({
                entityName: entityName,
                blockIds: Array.from(blockIds)
            }))
        }
    } : null
    
    const ontologySaveData = {
        entities: Array.from(globalEntities.value.entries()).map(([key, entity]) => ({
            key: key,
            id: entity.id,
            name: entity.name,
            type: entity.type,
            ...((entity as any).typeCandidate ? { typeCandidate: (entity as any).typeCandidate } : {}),
            ...((entity as any).typeResolution ? { typeResolution: (entity as any).typeResolution } : {}),
            ...(Array.isArray(entity.facts) && entity.facts.length ? { facts: entity.facts } : {}),
            nodeType: entity.nodeType,
            layer: entity.layer,
            description: entity.description,
            associatedBlocks: entity.associatedBlocks,
            associatedFiles: entity.associatedFiles,
            ...knowledgeMetaOf(entity),
        })),
        relations: Array.from(globalRelations.value.entries()).map(([key, relation]) => ({
            key: key,
            id: relation.id,
            source: relation.source,
            target: relation.target,
            type: relation.type,
            layer: relation.layer,
            description: relation.description,
            sourceBlocks: relation.sourceBlocks,
            strength: relation.strength,
            ...knowledgeMetaOf(relation),
        })),
        entityToBlocksIndex: Array.from(entityToBlocksIndex.value.entries()).map(([entityName, blockIds]) => ({
            entityName: entityName,
            blockIds: Array.from(blockIds)
        }))
    }
    
    const saveData = {
        config: {
            embedModel: model.value.embed,
            // 评测用嵌入模型（测试标签页选择；留空=跟随 embedModel）。只覆盖评测/检索实际使用的模型，
            // 不改动设置里的嵌入模型；随 .kb 落盘，下次加载自动恢复选择
            testEmbedModel: model.value.testEmbed || '',
            timestamp: new Date().toISOString(),
            // 3.2：向量只存 .kbdb（.kb 不再内联 A_vector）；3.1：测试结果侧车文件
            version: useDbAsSource ? "3.2" : "3.1",
            // false=精简模式/向量在 .kbdb：向量未写入 .kb
            saveVectors: writeInlineVectors,
            // 3.2：向量库引用（.kbdb 与 .kb 同目录）；检索时按 id 从库里取候选向量
            ...(useDbAsSource && vectorDbInfo
                ? { vectorStore: { kind: 'kbdb', file: kbdbName, dim: vectorDbInfo.stats.dim, model: model.value.embed, metric: 'cosine', quant: vectorDbInfo.stats.quant || 'float32', vectors: vectorDbInfo.stats.vectors } }
                : {}),
            // 是否把测试页结果写入侧车文件（false 时 .kb 不记 testDataFile，但历史侧车文件保留）
            saveTestResults: persistTestData,
            // 3.2：保存时自动写入 <库名>.kbdb（关掉后不自动建库；已有库仍增量同步）
            autoVectorDb,
            // 向量库精度（float32 / int8），随 .kb 保存，重建时据此重写
            vectorQuant: model.value.vectorQuant === 'int8' ? 'int8' : 'float32',
            // 测试结果侧车文件名（仅记录文件名，解析时拼同目录；空=没有测试结果文件）
            ...(persistTestData ? { testDataFile: testDataSidecarName(kbFileName) } : {}),
            summaryWeight: model.value.summaryWeight,
            sliceWeight: model.value.sliceWeight,
            ontologyBatchSize: model.value.ontologyBatchSize,
            // 类型 Schema 随知识库保存；含别名、来源范围与事实/检索/关系行为，旧版可忽略。
            knowledgeSchema: normalizeKnowledgeSchema(model.value.knowledgeSchema, String(model.value.ontologyEntityTypes || LEGACY_ENTITY_TYPES_SEED)),
            // 文件角色/来源指纹/转换稿保护与最近旧稿备份；体积远小于切片，随 .kb 一起携带。
            fileRegistry: JSON.parse(JSON.stringify(fileRegistry.value || {})),
            // 提取问题时是否边推理边向量化（默认 false：推理结束后统一补一次，避免反复切换嵌入模型）
            extractEmbedQuestions: !!model.value.extractEmbedQuestions,
            // 实体链接是否允许 LLM 兜底匹配（默认 true）
            entityLinkLlm: model.value.entityLinkLlm !== false,
            agentSubQueryWeight: model.value.agentSubQueryWeight,
            // Agentic 检索工具内部候选池大小（随 .kb 保存，保证同一策略在各入口/复现实验口径一致）
            agentToolTopN: model.value.agentToolTopN,
            searchConfig: {
                bm25Enabled: model.value.bm25Enabled,
                bm25Weight: model.value.bm25Weight,
                bm25K1: model.value.bm25K1,
                bm25B: model.value.bm25B,
                cosineWeight: model.value.cosineWeight,
                searchMethod: model.value.searchMethod,
                searchMode: model.value.searchMode,
                searchNum: model.value.searchNum,
                matchRatio: model.value.matchRatio,
                searchCharacter: model.value.searchCharacter,
                evidenceTopK: model.value.evidenceTopK,
                strategy: queryMethod.value,
            }
        },
        fileSummaries: fileSummaryData,
        fileIndex: fileIndexData,
        buildManifest: buildManifest.value,
        blocks: blocks.value.map((block: any) => {
            // 方案 A：切片不再保存问题相关字段（Q/Q_vector/Q_vectors），问题只存问题库
            const { fileSummaryScore, sliceScore, bm25Score, fileSummaryContent, A_overlap, Q, Q_vector, Q_vectors, A_vector, ...rest } = block
            // 3.2：向量在 .kbdb 里，.kb 不写 A_vector；其余情况与原来一致（精简模式也不写）
            if (useDbAsSource) return rest
            return writeInlineVectors ? { ...rest, A_vector } : rest
        }),
        ontology: ontologySaveData,
        communityResult: communityResult.value ? {
            communities: Array.from(communityResult.value.communities.entries()).map(([id, ids]) => ({ id, ids })),
            assignments: Array.from(communityResult.value.assignments.entries()).map(([nodeId, comId]) => ({ nodeId, comId })),
            count: communityResult.value.count,
            modularity: communityResult.value.modularity
        } : null,
        communityReports: communityReports.value,
        testCases: testCases.value,
        // 说明文字：在「版本管理」里编辑，随 .kb 保存（供同事/未来的自己识别这份库的用途）
        description: kbDescription.value,
        // Wiki 的人工/AI 修订、规则、日志、问答沉淀与生成状态随 .kb 保存；自动页仍由切片/实体/报告实时装配。
        wiki: exportKbWikiState(wikiSourceKey),
        // 测试页结果不再写进 .kb：另存 <库名>.testdata.json（见下方写盘顺序）
        testData: null,
        // 精简模式 / 3.2：问题向量(qVector)不写入 .kb（内存保留；首次问答按需补全）
        questions: writeSideVectors
            ? questionBank.value
            : questionBank.value.map((q: any) => {
                const { qVector, ...qRest } = q || {}
                return qRest
            }),
        extractProgress: extractProgressData,
        buildProgress: buildProgressData
    };
    
    // 保存不自动清理「缺失文件」的切片（避免误删内容）：仅在提示里告知，清理需在「文件」页手动执行
    const missingCount = missingFiles.value.length
    const missingHint = missingCount
        ? (store.locales === 'zh' ? `；注意：有 ${missingCount} 个文件已不在当前文件夹（其切片仍保留，可在「文件」页清理）` : `; note: ${missingCount} file(s) are missing from the folder (slices kept; clean up in the File view)`)
        : ''
    const sidecarPath = testDataSidecarPathOf(kbPath)
    const savedLabel = `${kbFolderName}/${kbFileName}`
    const testDataLabel = `${kbFolderName}/${testDataSidecarName(kbFileName)}`
    // 「保存为新版本」时目标库文件夹可能还不存在（saveFile 不建目录）：
    // 先显式建目录，否则侧车写入会失败并连累 .kb 一起不写。
    try {
        await getPlatform().fs.ensureDir(kbDir)
    } catch { /* 已存在/无权限：下面写入失败会有明确提示 */ }
    // 写盘顺序：测试结果侧车先落盘，成功后才写 .kb（避免 .kb 指向一个不存在的 testDataFile）；
    // 侧车写失败时**不阻断 .kb**，改为把测试结果内联回 .kb 并在状态栏说明（数据不丢）。
    // 这里必须 await：写完再重建版本列表并选中新版本（以前是 "void" 异步 + 立刻扫描，
    // 扫描时文件还没落盘 → 版本下拉里看不到刚保存的版本）。
    const writeOk = await (async (): Promise<boolean> => {
        try {
            let sidecarFailed = false
            if (persistTestData) {
                const payload = {
                    version: 1,
                    savedAt: new Date().toISOString(),
                    kb: kbFileName,
                    data: testData.value ?? null,
                }
                const sideRes = await getPlatform().fs.writeText(sidecarPath, JSON.stringify(payload))
                const sideOk = !!sideRes?.success
                if (!sideOk) {
                    sidecarFailed = true
                    console.error('[knowRAG] 测试结果侧车写入失败，改为内联进 .kb:', sidecarPath, sideRes?.error)
                    ;(saveData as any).testData = testData.value ?? null
                    if (saveData.config) delete (saveData.config as any).testDataFile
                }
            } else if ((saveData.config as any)?.testDataFile) {
                delete (saveData.config as any).testDataFile
            }
            const success = await getPlatform().fs.saveText(kbPath, JSON.stringify(saveData))
            if (success) {
                // 「保存为新版本」：把当前 Wiki 状态复制到新版本 key，版本下拉切到新版本后页面不丢失。
                if (wikiTargetKey && wikiSourceKey !== wikiTargetKey) copyKbWikiState(wikiSourceKey, wikiTargetKey)
                // 自愈：向量库已经完整（vectors ≥ 切片数），但本次仍写成了内联向量
                // （旧渲染层代码/竞态/写库判断失败都可能造成）→ 立即重写成 3.2 瘦身版，
                // 保证"库完整时 .kb 一定不含 A_vector"，不会出现保存后体积反而变大。
                if (!useDbAsSource && vectorDbInfo?.exists && blocks.value.length > 0
                    && vectorDbInfo.stats.vectors >= blocks.value.length) {
                    try {
                        for (const b of (saveData.blocks as any[])) delete b.A_vector
                        // 文件摘要 / 文件索引 / 问题向量也一起移除（3.2 下检索按需补算）
                        for (const v of Object.values((saveData as any).fileSummaries || {})) delete (v as any).vector
                        for (const v of Object.values((saveData as any).fileIndex || {})) delete (v as any).vector
                        for (const q of ((saveData as any).questions || [])) delete (q as any).qVector
                        ;(saveData.config as any).version = '3.2'
                        ;(saveData.config as any).saveVectors = false
                        ;(saveData.config as any).vectorStore = {
                            kind: 'kbdb', file: kbdbName, dim: vectorDbInfo.stats.dim,
                            model: model.value.embed, metric: 'cosine', quant: vectorDbInfo.stats.quant || 'float32', vectors: vectorDbInfo.stats.vectors,
                        }
                        const reOk = await getPlatform().fs.saveText(kbPath, JSON.stringify(saveData))
                        if (reOk) {
                            useDbAsSource = true
                            console.warn('[knowRAG] 保存后检测到向量库完整，已自动把 .kb 重写为 3.2（移除内联向量）')
                        }
                    } catch (e) {
                        console.warn('[knowRAG] 保存后自动瘦身失败（.kb 保持内联）:', e)
                    }
                } else if (!useDbAsSource && vectorDbInfo?.exists) {
                    console.warn(`[knowRAG] 向量库不完整（${vectorDbInfo.stats.vectors}/${blocks.value.length}），本次写内联向量`)
                }
                const zh = store.locales === 'zh'
                const parts: string[] = []
                parts.push(zh ? `文件 ${savedLabel} 保存成功` : `${savedLabel} saved`)
                if (!writeInlineVectors && !useDbAsSource) parts.push(zh ? '精简模式：未写入向量数据，首次问答将重新推导' : 'slim mode: no vectors, re-derived on first Q&A')
                if (useDbAsSource) parts.push(zh ? '向量已写入 .kbdb，.kb 不再内联（体积减小）' : 'vectors written to .kbdb; .kb no longer inlines them (smaller file)')
                if (sidecarFailed) parts.push(zh ? `测试结果文件写入失败，已内联保存进 .kb` : 'test-results file failed; saved inline in the .kb')
                else if (persistTestData) parts.push(zh ? `测试结果单独存为 ${testDataLabel}` : `test results kept in ${testDataLabel}`)
                // 让用户直接看到这次保存落盘的体积（以及为什么没瘦身）
                if (!useDbAsSource && vectorDbInfo?.exists) {
                    parts.push(zh
                        ? `向量库不完整（${vectorDbInfo.stats.vectors}/${blocks.value.length}），本次写内联向量`
                        : `vector DB incomplete (${vectorDbInfo.stats.vectors}/${blocks.value.length}); vectors kept inline this time`)
                }
                try {
                    const listing = await getPlatform().fs.listTreeWithRelations(kbDir, 1)
                    const sizeOf = (name: string) => Number((listing?.fileList || []).find((f: any) => f?.label === name)?.size) || 0
                    const kbSize = sizeOf(kbFileName)
                    const dbSize = sizeOf(kbdbName)
                    if (kbSize) {
                        parts.push(zh
                            ? `.kb ${formatVectorBytes(kbSize)}${dbSize ? ` + .kbdb ${formatVectorBytes(dbSize)}` : ''}`
                            : `.kb ${formatVectorBytes(kbSize)}${dbSize ? ` + .kbdb ${formatVectorBytes(dbSize)}` : ''}`)
                    }
                } catch { /* 体积展示失败不影响保存 */ }
                // 保存为新版本：学习记录 / 试卷库跟着复制过去（测试结果已在上面按开关单独写）
                if (isNewTarget) {
                    const copied: string[] = []
                    const srcStem = sourceKbPath.replace(/\\/g, '/').replace(/\.kb$/i, '')
                    for (const suffix of ['.learning', '.learning.json', '.exams.json']) {
                        const src = `${srcStem}${suffix}`
                        try {
                            const res = await getPlatform().fs.copyFile(src, kbDir)
                            if (res?.success) copied.push(suffix)
                        } catch { /* 源文件不存在：跳过 */ }
                    }
                    if (copied.length) parts.push(zh ? `已迁移 ${copied.join('、')}` : `migrated ${copied.join(', ')}`)
                }
                kb_state.value = parts.filter(Boolean).join(zh ? '；' : '; ') + missingHint
                kbVectorStoreBacked.value = useDbAsSource
                kbVectorStoreCount.value = useDbAsSource ? blocks.value.length : 0
                return true
            }
            kb_state.value = '文件保存失败';
            return false
        } catch (error) {
            console.error(error);
            kb_state.value = '文件保存出错';
            return false
        }
    })()
    // 立即重建版本列表并选中刚保存的那一版（下拉里马上可见）
    await scanKnowledgeBases()
    if (writeOk) {
        const idx = knowledgeBases.value.findIndex((kb: any) => String(kb.path).replace(/\\/g, '/') === kbPath.replace(/\\/g, '/'))
        if (idx >= 0) selectedKbIndex.value = idx
        lastLoadedKbPath = kbPath
    }
}

/**
 * 保存当前版本：直接覆盖当前 `.kb`（不弹命名框），并做与「保存为新版本」相同的
 * 向量库增量同步 / 测试结果侧车 / 3.2 瘦身逻辑。
 */
const saveCurrentVersion = async () => {
    const p = currentKbPath.value || String(lastLoadedKbPath || '')
    if (!p) {
        // 自动知识库（没有 .kb 文件）：走"另存"流程，让用户输入名称后保存
        await save()
        return
    }
    await save({ targetPath: p })
}
/** 是否可"保存当前版本"：有已加载的 .kb，或自动知识库已经有文件/切片可保存 */
const canSaveCurrentVersion = computed(() => !!(currentKbPath.value || lastLoadedKbPath || blocks.value.length > 0 || files.value.length > 0))

/**
 * 重建向量库（处理面板 → 重建向量库）：
 * 1) 3.2 的 .kb 没有内联向量 → 缺少向量的切片先重新向量化；
 * 2) 再保存当前版本（保存流程会自动 upsert .kbdb + 瘦身 .kb）。
 */
const handleRebuildVectorDb = async () => {
    if (!blocks.value.length) {
        ElMessage.warning(store.locales === 'zh' ? '请先加载知识库' : 'Load a knowledge base first')
        return
    }
    const kbPath = String(currentKbPath.value || lastLoadedKbPath || '')
    if (!kbPath) {
        ElMessage.warning(store.locales === 'zh' ? '请先保存一个知识库版本' : 'Save a KB version first')
        return
    }
    try {
        await ElMessageBox.confirm(
            store.locales === 'zh'
                ? '重建 .kbdb 并更新当前版本？缺少向量的切片会先重新向量化，已有向量直接写入新库（耗时取决于嵌入模型与切片数），完成后更新并保存当前知识库版本。'
                : 'Rebuild .kbdb and update the current version? Slices missing vectors are re-embedded first; existing vectors are written to the new DB (time depends on the embed model and slice count), then the current knowledge base version is updated and saved.',
            store.locales === 'zh' ? '重建向量库' : 'Rebuild vector DB',
            { confirmButtonText: store.locales === 'zh' ? '开始重建' : 'Rebuild', cancelButtonText: store.locales === 'zh' ? '取消' : 'Cancel', type: 'warning' },
        )
    } catch { return }
    const missing = blocks.value.filter((b: any) => !Array.isArray(b.A_vector) || !b.A_vector.length).length
    if (missing > 0) {
        kb_state.value = store.locales === 'zh'
            ? `重建向量库：正在重新向量化 ${missing} 个切片…`
            : `Rebuilding vector DB: re-embedding ${missing} slices…`
        try {
            await embedBlocks()
        } catch (e: any) {
            kb_state.value = store.locales === 'zh' ? `重新向量化失败：${e?.message || e}` : `Re-embed failed: ${e?.message || e}`
            return
        }
    }
    // 先在临时库里建好（含当前精度），成功后原子替换旧库；中途失败旧库不受影响
    const tmpKb = kbPath.replace(/\.kb$/i, '') + '.rebuild.kb'
    const desiredQuant = model.value.vectorQuant === 'int8' ? 'int8' : 'float32'
    try {
        const { chunks, total, dim } = buildVectorChunks(blocks.value as any)
        if (!total) throw new Error(store.locales === 'zh' ? '没有可用向量' : 'no vectors available')
        await deleteVectorDb(tmpKb).catch(() => {})
        await upsertVectorChunks(tmpKb, chunks, {
            model: model.value.embed, dim, quant: desiredQuant,
            onProgress: (done, all) => { kb_state.value = store.locales === 'zh' ? `重建向量库 ${done}/${all}…` : `Rebuilding vector DB ${done}/${all}…` },
        })
        const fileItems = [...fileIndex.value.entries()]
            .filter(([, e]: any) => Array.isArray(e?.vector) && e.vector.length > 0)
            .map(([file, e]: any) => ({ file: String(file), vector: e.vector as number[], hash: String(e?.contentHash || '') }))
        if (fileItems.length) await upsertFileVectorsToDb(tmpKb, fileItems, desiredQuant)
        await replaceVectorDb(kbPath, tmpKb)
        kb_state.value = store.locales === 'zh' ? '向量库已重建，正在保存 .kb…' : 'Vector DB rebuilt; saving .kb…'
    } catch (e: any) {
        await deleteVectorDb(tmpKb).catch(() => {})
        kb_state.value = store.locales === 'zh' ? `重建向量库失败：${e?.message || e}` : `Rebuild failed: ${e?.message || e}`
        return
    }
    await saveCurrentVersion()
}

const loadKnowledgeBases = async function(index?: number) {
    const loadIndex = index !== undefined ? index : selectedKbIndex.value
    
    if (knowledgeBases.value.length === 0 || loadIndex < 0 || loadIndex >= knowledgeBases.value.length) {
        kb_state.value = store.locales === 'zh' ? '没有可用的知识库文件' : 'No knowledge base files available'
        return
    }
    
    const kbFile = knowledgeBases.value[loadIndex]

    // 自动知识库：使用当前文件夹自动切片/向量化构建的数据（问答时自动准备，也可手动处理）
    if ((kbFile as any).auto) {
        // 用户明确切回自动知识库：清掉「上次加载的 .kb」记忆，避免下次重挂又把它拉回来
        lastLoadedKbPath = null
        // 重新选择自动知识库时，清除所有切片/文件摘要/本体/社区/报告/测试用例等，与初始化进入模块一致
        resetKbState()
        // 刷新当前文件夹文件列表（不切块），等同 init 入口行为
        if (store.root) {
            try { await loadFolderFiles(store.root, false) } catch (e) { console.warn('刷新文件列表失败:', e) }
        }
        viewMode.value = 'qa'
        isKbLoaded.value = false
        kb_state.value = store.locales === 'zh'
            ? '已切换到自动知识库：问答将自动切片/向量化，也可手动处理'
            : 'Auto KB: QA will auto-slice/embed, or process manually'
        return
    }

    try {
        const content = await getPlatform().fs.readText(kbFile.path)
        const saveData = JSON.parse(content)
        
        const version = saveData.config?.version || "1.0"
        
        if (version !== "3.2" && version !== "3.1" && version !== "3.0" && version !== "2.5" && version !== "2.4") {
            throw new Error(`不支持的知识库版本: ${version}，请使用版本 2.4+ 的知识库文件`)
        }
        
        if (!saveData.blocks || !saveData.config || !saveData.fileSummaries) {
            throw new Error('知识库文件格式错误')
        }

        // 新版 .kb 携带 Wiki 状态；旧版本 .kb 没有该字段时保留本机原有数据。
        importKbWikiState(normalizeKbProcessingPath(kbFile.path), (saveData as any).wiki)
        
        // 说明文字（版本管理页编辑）随 .kb 恢复
        kbDescription.value = String(saveData.description || '')
        // 3.2：向量在 .kbdb（.kb 里没有 A_vector）——界面按「已向量化」处理，检索时按候选回填向量
        kbVectorStoreBacked.value = !!saveData.config?.vectorStore
        kbVectorStoreCount.value = Number(saveData.config?.vectorStore?.vectors) || 0
        
        fileSummaries.value.clear()
        Object.entries(saveData.fileSummaries).forEach(([key, value]: [string, any]) => {
            fileSummaries.value.set(key, {
                content: value.content,
                vector: value.vector
            })
        })
        
        // 恢复文件级摘要索引（方案B）
        fileIndex.value.clear()
        if (saveData.fileIndex) {
            Object.entries(saveData.fileIndex).forEach(([key, value]: [string, any]) => {
                fileIndex.value.set(key, {
                    content: value.content,
                    vector: value.vector,
                    contentHash: value.contentHash
                })
            })
        }
        // 兼容旧 .kb：只有 fileSummaries（旧字段）而没有 fileIndex 时，按同样文件路径回填摘要文本，
        // 否则「文件摘要状态 / 摘要向量缓存 / file_score 文件通道」都看不到这些已存在的摘要
        fileSummaries.value.forEach((v: any, key: string) => {
            const idx = fileIndex.value.get(key)
            if (idx?.content) return
            fileIndex.value.set(key, {
                content: idx?.content || v?.content || '',
                vector: idx?.vector || v?.vector || undefined,
                contentHash: idx?.contentHash,
            })
        })
        // 恢复构建清单（增量变更检测基准）
        buildManifest.value = saveData.buildManifest || {}
        
        blocks.value = saveData.blocks
        isKbLoaded.value = true
        // 记住本次成功加载的 .kb：面板重挂时 init 会优先把它重新打开（而不是回退到自动知识库）
        lastLoadedKbPath = kbFile.path
        resetScrollLoad()
        
        if (saveData.config.embedModel) {
            model.value.embed = saveData.config.embedModel
            // .kb 自带的嵌入模型（与已存向量维度一致）：锁定，避免被设置页默认自动覆盖
            embedPinned.value = true
        } else {
            embedPinned.value = false
        }
        // 评测用嵌入模型（测试标签页选择）：随 .kb 恢复；等于默认嵌入模型时视作「跟随设置」
        const savedTestEmbed = String(saveData.config.testEmbedModel || '')
        model.value.testEmbed = (savedTestEmbed && savedTestEmbed !== String(model.value.embed || '')) ? savedTestEmbed : ''
        if (saveData.config.summaryWeight !== undefined) {
            model.value.summaryWeight = saveData.config.summaryWeight
        }
        if (saveData.config.sliceWeight !== undefined) {
            model.value.sliceWeight = saveData.config.sliceWeight
        }
        // 精简模式开关：.kb 记录了 saveVectors=false 时恢复（后续保存默认仍不写向量）
        if (saveData.config.saveVectors !== undefined) {
            model.value.saveVectors = saveData.config.saveVectors !== false
        model.value.autoVectorDb = saveData.config.autoVectorDb !== false
        model.value.vectorQuant = saveData.config.vectorQuant === 'int8' ? 'int8' : 'float32'
        }
        // 测试结果开关与快照：开关随 .kb 恢复；快照存在即恢复（哪怕当前开关被关掉，先展示已有数据，重存时才按开关丢弃）
        if (saveData.config.saveTestResults !== undefined) {
            model.value.saveTestResults = saveData.config.saveTestResults === true
        }
        // 测试页结果：3.1 起在侧车文件 <库名>.testdata.json（同目录）；旧版 .kb 里是内联 testData
        const sidecarName = String(saveData.config.testDataFile || '')
        const legacyTestData = (saveData as any).testData || null
        if (sidecarName) {
            const sidecarPath = `${dirOfPath(kbFile.path)}/${sidecarName}`
            try {
                const sidecarText = await getPlatform().fs.readText(sidecarPath)
                const parsed = JSON.parse(sidecarText)
                testData.value = parsed?.data ?? parsed ?? null
            } catch (e) {
                // 侧车缺失/损坏不阻断加载：测试页只是没数据，切片与检索不受影响
                testData.value = null
                console.warn('[knowRAG] 测试结果文件读取失败:', sidecarPath, e)
                kb_state.value = store.locales === 'zh'
                    ? `已加载 ${kbFile.label}，但测试结果文件 ${sidecarName} 缺失或损坏`
                    : `Loaded ${kbFile.label}, but ${sidecarName} is missing or broken`
            }
        } else {
            testData.value = legacyTestData
            // 旧格式：把内联测试结果搬到侧车文件，并重写成 3.1（后台执行，失败不影响使用）
            if (legacyTestData) void migrateInlineTestData(kbFile.path, saveData)
        }
        if (saveData.config.ontologyBatchSize !== undefined) {
            model.value.ontologyBatchSize = saveData.config.ontologyBatchSize
        }
        // 新版读取自己的类型 Schema；旧 .kb 没有该字段时从旧实体类型提示词迁移，不继承上一个知识库的临时 schema。
        model.value.knowledgeSchema = saveData.config.knowledgeSchema
            ? normalizeKnowledgeSchema(saveData.config.knowledgeSchema)
            : createKnowledgeSchemaFromLegacy(String(model.value.ontologyEntityTypes || LEGACY_ENTITY_TYPES_SEED))
        fileRegistry.value = saveData.config.fileRegistry && typeof saveData.config.fileRegistry === 'object'
            ? JSON.parse(JSON.stringify(saveData.config.fileRegistry))
            : {}
        if (saveData.config.extractEmbedQuestions !== undefined) {
            model.value.extractEmbedQuestions = !!saveData.config.extractEmbedQuestions
        }
        if (saveData.config.entityLinkLlm !== undefined) {
            model.value.entityLinkLlm = !!saveData.config.entityLinkLlm
        }
        if (saveData.config.agentSubQueryWeight !== undefined) {
            model.value.agentSubQueryWeight = saveData.config.agentSubQueryWeight
        }
        if (saveData.config.agentToolTopN !== undefined) {
            model.value.agentToolTopN = saveData.config.agentToolTopN
        }
        
        if (saveData.config.searchConfig) {
            const sc = saveData.config.searchConfig
            if (sc.bm25Enabled !== undefined) model.value.bm25Enabled = sc.bm25Enabled
            if (sc.bm25Weight !== undefined) model.value.bm25Weight = sc.bm25Weight
            if (sc.bm25K1 !== undefined) model.value.bm25K1 = sc.bm25K1
            if (sc.bm25B !== undefined) model.value.bm25B = sc.bm25B
            if (sc.cosineWeight !== undefined) model.value.cosineWeight = sc.cosineWeight
            // 旧 .kb 可能保存了 MDS / MDS(M) / PCA：它们属于降维可视化，不是检索度量，
            // 也不被任何检索策略消费；加载时统一归一到 CS，避免继续用 2D 距离覆盖策略分。
            if (sc.searchMethod !== undefined) {
                model.value.searchMethod = String(sc.searchMethod) === 'CS(M)' ? 'CS(M)' : 'CS'
            }
            if (sc.searchMode !== undefined) model.value.searchMode = sc.searchMode
            if (sc.searchNum !== undefined) model.value.searchNum = sc.searchNum
            if (sc.matchRatio !== undefined) model.value.matchRatio = sc.matchRatio
            if (sc.searchCharacter !== undefined) model.value.searchCharacter = sc.searchCharacter
            if (sc.evidenceTopK !== undefined) model.value.evidenceTopK = sc.evidenceTopK
            // 优先使用 .kb 保存的检索策略；策略名称对应不上时回退相似度
            if (sc.strategy !== undefined) {
                queryMethod.value = getEnabledStrategies().some(s => s.id === sc.strategy) ? sc.strategy : 'similarity'
            }
        }
        
        if (saveData.ontology) {
            globalEntities.value.clear()
            globalRelations.value.clear()
            entityToBlocksIndex.value.clear()
            
            for (const entityData of saveData.ontology.entities) {
                const entity: OntologyEntity = {
                    id: entityData.id,
                    name: entityData.name,
                    type: entityData.type || 'entity',
                    ...(entityData.typeCandidate ? { typeCandidate: entityData.typeCandidate } : {}),
                    ...(entityData.typeResolution ? { typeResolution: entityData.typeResolution } : {}),
                    ...(Array.isArray(entityData.facts) && entityData.facts.length ? { facts: entityData.facts } : {}),
                    nodeType: entityData.nodeType || entityData.type || 'entity',
                    layer: entityData.layer || 'data',
                    description: entityData.description,
                    associatedBlocks: entityData.associatedBlocks,
                    associatedFiles: entityData.associatedFiles,
                    ...knowledgeMetaOf(entityData),
                }
                globalEntities.value.set(entityData.key || entityData.name.toLowerCase(), entity)
            }
            
            for (const relationData of saveData.ontology.relations) {
                const relation: OntologyRelation = {
                    id: relationData.id,
                    source: relationData.source,
                    target: relationData.target,
                    type: relationData.type,
                    layer: relationData.layer,
                    description: relationData.description,
                    sourceBlocks: relationData.sourceBlocks || [],
                    strength: relationData.strength,
                    ...knowledgeMetaOf(relationData),
                }
                globalRelations.value.set(relationData.key, relation)
            }
            
            for (const indexData of saveData.ontology.entityToBlocksIndex || []) {
                entityToBlocksIndex.value.set(indexData.entityName, new Set(indexData.blockIds))
            }
            
            // 恢复社区检测结果
            if (saveData.communityResult) {
                const communities = new Map<number, string[]>()
                for (const { id, ids } of (saveData.communityResult.communities || [])) {
                    communities.set(id, ids)
                }
                const assignments = new Map<string, number>()
                for (const { nodeId, comId } of (saveData.communityResult.assignments || [])) {
                    assignments.set(nodeId, comId)
                }
                communityResult.value = {
                    communities,
                    assignments,
                    count: saveData.communityResult.count || communities.size,
                    modularity: saveData.communityResult.modularity ?? 0
                }
            }

            // 恢复社区报告
            if (saveData.communityReports) {
                communityReports.value = saveData.communityReports
            }

            // 恢复测试用例（若 .kb 中保存了；旧文件无 refs 字段时归一为 []，测试页退化为文本匹配）
            // source 记录该测试集是「问题库派生」还是「外部 Excel 导入的独立测试集」
            if (saveData.testCases) {
                const tc = saveData.testCases as any
                testCases.value = {
                    questions: tc.questions || [],
                    answers: tc.answers || [],
                    refs: Array.isArray(tc.refs) ? tc.refs : [],
                    source: tc.source === 'external' ? 'external' : 'bank',
                }
            }

            // 恢复问题库（若 .kb 保存了 questions；旧库无此字段则从切片 Q 向后兼容重建）
            // 方案 A：问题库只从 .kb 的 questions 字段恢复（旧库无该字段 → 为空，不再从切片重建）
            if (saveData.questions && Array.isArray(saveData.questions)) {
                questionBank.value = (saveData.questions as KbQuestion[]).map(q => normalizeQuestionAnswerFields(q))
                for (const q of questionBank.value) {
                    const m = /(\d+)$/.exec(q.id || '')
                    if (m) qSeq = Math.max(qSeq, Number(m[1]))
                }
            } else {
                questionBank.value = []
            }
            // 剥离旧 .kb 切片上遗留的问题字段（Q/Q_vector/Q_vectors），统一由问题库承载
            for (const b of saveData.blocks || []) {
                if (!b) continue
                delete b.Q; delete b.Q_vector; delete b.Q_vectors
            }

            // 恢复本体数据和社区数据后再更新视图（确保 communityId 能写入节点）
            updateOntologyViewer()
            updateEntityCards()
            reconcileEntityTypesWithSchema()
            // 知识库概况（本体/社区等）由问答页底部状态栏显示，此处不再弹通知
        } else {
            kb_state.value = (store.locales === 'zh' ? 
                `已加载知识库: ${kbFile.label}` : 
                `Loaded knowledge base: ${kbFile.label}`)
        }
        
        if (saveData.extractProgress && saveData.extractProgress.currentIndex > 0 && saveData.extractProgress.currentIndex < saveData.extractProgress.totalCount) {
            extractProgress.value = {
                isRunning: false,
                isPaused: true,
                currentIndex: saveData.extractProgress.currentIndex,
                totalCount: saveData.extractProgress.totalCount,
                startTime: saveData.extractProgress.startTime
            }
            saveExtractProgress()
            kb_state.value += (store.locales === 'zh' ? 
                `，检测到未完成的问题提取进度，可点击"继续"恢复` : 
                `, unfinished extraction progress detected, click "Resume" to continue`)
        } else {
            clearExtractProgress()
        }
        
        if (saveData.buildProgress && saveData.buildProgress.currentBatchIndex > 0 && saveData.buildProgress.currentBatchIndex < saveData.buildProgress.totalBatches) {
            if (saveData.buildProgress.savedOntologyState) {
                globalEntities.value.clear()
                globalRelations.value.clear()
                entityToBlocksIndex.value.clear()
                
                for (const entityData of saveData.buildProgress.savedOntologyState.entities) {
                    const entity: OntologyEntity = {
                        id: entityData.id,
                        name: entityData.name,
                        type: entityData.type || 'entity',
                        ...(entityData.typeCandidate ? { typeCandidate: entityData.typeCandidate } : {}),
                        ...(entityData.typeResolution ? { typeResolution: entityData.typeResolution } : {}),
                        ...(Array.isArray(entityData.facts) && entityData.facts.length ? { facts: entityData.facts } : {}),
                        nodeType: entityData.nodeType || entityData.type || 'entity',
                        layer: entityData.layer || 'data',
                        description: entityData.description,
                        associatedBlocks: entityData.associatedBlocks,
                        associatedFiles: entityData.associatedFiles,
                        ...knowledgeMetaOf(entityData),
                    }
                    globalEntities.value.set(entityData.key, entity)
                }
                
                for (const relationData of saveData.buildProgress.savedOntologyState.relations) {
                    const relation: OntologyRelation = {
                        id: relationData.id,
                        source: relationData.source,
                        target: relationData.target,
                        type: relationData.type,
                        layer: relationData.layer,
                        description: relationData.description,
                        sourceBlocks: relationData.sourceBlocks || [],
                        strength: relationData.strength,
                        ...knowledgeMetaOf(relationData),
                    }
                    globalRelations.value.set(relationData.key, relation)
                }
                
                for (const indexData of saveData.buildProgress.savedOntologyState.entityToBlocksIndex) {
                    entityToBlocksIndex.value.set(indexData.entityName, new Set(indexData.blockIds))
                }
                
                updateOntologyViewer()
                updateEntityCards()
                reconcileEntityTypesWithSchema()
            }
            
            // 与「问题提取」一致：加载到未完成/进行中的本体构建进度时不自动继续，
            // 统一恢复为「可恢复（暂停）」状态，等待用户在「实体」或「图谱」页点击「继续」后再运行。
            const savedRun = saveData.buildProgress.isRunning === true || saveData.buildProgress.isPaused === true
            // 旧版 bug 残留：批次索引 ≥ 总批次数（已完成/越界如 20/19）→ 视为“已完成”，不再进入可恢复状态
            const staleDone = (saveData.buildProgress.totalBatches || 0) > 0
                && (saveData.buildProgress.currentBatchIndex || 0) >= saveData.buildProgress.totalBatches
            const resumable = savedRun && !staleDone
            
            if (resumable) {
                buildProgress.value = {
                    isRunning: true,
                    isPaused: true,
                    currentBatchIndex: saveData.buildProgress.currentBatchIndex,
                    totalBatches: saveData.buildProgress.totalBatches,
                    currentFileIndex: saveData.buildProgress.currentFileIndex,
                    totalFiles: saveData.buildProgress.totalFiles,
                    currentBatchInFile: saveData.buildProgress.currentBatchInFile,
                    totalBatchesInFile: saveData.buildProgress.totalBatchesInFile,
                    startTime: saveData.buildProgress.startTime,
                    savedOntologyState: saveData.buildProgress.savedOntologyState
                }
                saveBuildProgress()
                kb_state.value += (store.locales === 'zh'
                    ? `，检测到未完成的本体构建进度 (${buildProgress.value.currentBatchIndex}/${buildProgress.value.totalBatches} 批次)，请在「实体」或「图谱」页点击「继续」恢复`
                    : `, unfinished ontology build progress detected (${buildProgress.value.currentBatchIndex}/${buildProgress.value.totalBatches} batches), click "Resume" on the Entities or Graph tab to continue`)
            } else if (staleDone) {
                // 忽略旧版遗留的“已完成/越界”进度记录，避免每次重读都提示 20/19
                clearBuildProgress()
                kb_state.value += (store.locales === 'zh'
                    ? '，已忽略旧的本体构建进度记录（批次已越界，视为已完成）'
                    : ', ignored stale ontology build progress record (batch index out of range, treated as done)')
            }
        } else {
            clearBuildProgress()
        }
        
        // 打开 KB 后自动检测文件变更 → 增量更新（异步，状态/进度在 prep-status-panel 展示）
        // 恢复 fileIndex/fileSummaries/blocks 后刷新文件摘要状态
        scanSummaryStatus()
        autoCheckIncremental()
    } catch (error:any) {
        console.error('加载知识库出错:', error)
        const msg = String(error?.message || error || '')
        // 超大 .kb（内联向量/测试结果）会撞 V8 字符串上限：提供流式迁移并自动重新加载
        if (/string length|too long|ERR_STRING_TOO_LONG|Invalid string/i.test(msg)) {
            const zh = store.locales === 'zh'
            try {
                await ElMessageBox.confirm(
                    zh
                        ? `这个 .kb 文件太大（${msg}），无法一次性读入内存。是否流式迁移为 3.2（向量写入 .kbdb、移除内联向量，原文件备份为 .legacy.bak）后自动重新加载？`
                        : `This .kb is too large to load as one string (${msg}). Migrate it in streaming mode (vectors → .kbdb, remove inline vectors, original backed up as .legacy.bak) and reload?`,
                    zh ? '知识库过大' : 'Oversized knowledge base',
                    { confirmButtonText: zh ? '流式迁移' : 'Migrate', cancelButtonText: zh ? '取消' : 'Cancel', type: 'warning' },
                )
            } catch { return }
            try {
                await migrateLegacyKb(kbFile.path)
                await scanKnowledgeBases()
                const idx = knowledgeBases.value.findIndex((k: any) => String(k.path).replace(/\\/g, '/') === String(kbFile.path).replace(/\\/g, '/'))
                if (idx >= 0) await loadKnowledgeBases(idx)
            } catch (e: any) {
                kb_state.value = zh ? `流式迁移失败：${e?.message || e}` : `Streaming migration failed: ${e?.message || e}`
            }
            return
        }
        kb_state.value = store.locales === 'zh'
            ? `加载知识库出错: ${msg}`
            : `Error loading knowledge base: ${msg}`
    }
}

const scanKnowledgeBases = async function() {
    if (!store.root) return
    // 记录当前选中的知识库：重建列表后若它不在扫描结果里（如从外部打开的工作区外 .kb），需保留
    const prevSelected: any = knowledgeBases.value[selectedKbIndex.value]
    try {
        const result = await aikmIpc.invoke("getFilesRelation", store.root, 3)
        if (!result) return

        const { fileList = [] } = result
        const kbFiles = fileList.filter((file: any) => file.path.endsWith('.kb'))
        
        kbFiles.sort((a: any, b: any) => {
            return (b.mtime || 0) - (a.mtime || 0)
        })
        
        // 有已保存的知识库时，最前面提供"自动知识库"（当前文件夹自动切片/向量化，问答时自动准备）
        if (kbFiles.length > 0) {
            knowledgeBases.value = [
                { label: store.locales == 'zh' ? '自动知识库' : 'Auto KB', auto: true, path: '' },
                ...kbFiles
            ]
        } else {
            knowledgeBases.value = []
        }
        
        // 保留当前选择；失效时回退到自动知识库
        if (selectedKbIndex.value >= knowledgeBases.value.length || selectedKbIndex.value < 0) {
            selectedKbIndex.value = 0
        }
    } catch (error) {
        console.error('扫描知识库出错:', error)
    }
    // 外部打开的 .kb 可能不在工作区扫描结果中：把它加回列表并保持选中，避免初始化扫描“偷走”当前知识库
    if (prevSelected && prevSelected.path && !knowledgeBases.value.some((k: any) => k.path === prevSelected.path)) {
        const autoCount = knowledgeBases.value.filter((k: any) => k.auto).length
        knowledgeBases.value.splice(autoCount, 0, prevSelected)
        selectedKbIndex.value = autoCount
    }
}

const init = async function(skipFolderLoad = false) {
    // skipFolderLoad：已从外部打开知识库时跳过工作区文件加载。
    // loadFolderFiles 会清空 blocks/问题库/文件摘要（并把 embedPinned 置回 false，
    // 使 .kb 自带的嵌入模型被设置页默认模型覆盖）——这正是「只看到本体、看不到切片和问题」的原因。
    if (!skipFolderLoad && store.root) {
        try {
            // 初始化时保持问答页，不切换到文件视图
            await loadFolderFiles(store.root, false)
        } catch (e) {
            console.warn('加载文件夹失败或无内容:', e)
        }
    }

    await scanKnowledgeBases()
    await getModel()
    // 组件重挂（保活未命中/窗口重载）：优先恢复上次加载的知识库与停留的标签页，
    // 否则会回退到「自动知识库」并把已加载的切片/问题库/文件摘要清空（用户看到的就是「数据没了」）
    if (!skipFolderLoad && lastLoadedKbPath && knowledgeBases.value.some((k: any) => k.path === lastLoadedKbPath)) {
        try {
            // 快照兜底：.kb 里可能没存测试结果（未开启「保存测试结果到 KB 文件」），
            // 但模块级快照里有 → 别让 openKbByPath 里的赋值把它清成 null
            const snapshotBefore = testData.value
            await openKbByPath(lastLoadedKbPath)
            if (!testData.value && snapshotBefore) testData.value = snapshotBefore
            // openKbByPath 会把视图切到问答：恢复到上次停留的标签页（例如「测试」）
            viewMode.value = lastViewMode || 'qa'
            return
        } catch (e) {
            console.warn('[knowRAG] 恢复上次知识库失败，回退到默认视图:', e)
        }
    }
    // 默认进入问答模块（loadFolderFiles 默认会切到文件视图，这里恢复）；
    // 外部刚打开 .kb 的流程（skipFolderLoad）保持原行为进问答，其余情况回到上次停留的标签页
    viewMode.value = skipFolderLoad ? 'qa' : (lastViewMode || 'qa')
}

const atlasModuleRef = ref()
function scheduleRefreshAtlas(delay = 180) {
    if (viewMode.value === 'atlas' && atlasModuleRef.value) {
        atlasModuleRef.value.scheduleRefreshAtlas(delay)
    }
}

const handleLoadKnowledgeBase = async (target: number | string) => {
    // 版本管理面板按**路径**请求加载：两个面板的排序不同（父级按 mtime、配置页按文件名），
    // 传索引会加载到另一份库，所以这里优先按路径解析，索引仅作兼容回退。
    if (typeof target === 'string' && target) {
        const idx = knowledgeBases.value.findIndex((k: any) => k?.path === target)
        if (idx >= 0) { await loadKnowledgeBases(idx); return }
    }
    await loadKnowledgeBases(typeof target === 'number' ? target : 0)
}

/**
 * 版本管理面板改了说明（写入 .kb）→ 同步主模块内存里的 kbDescription，
 * 否则主模块下一次「保存」会用旧值把新说明覆盖掉。
 */
const handleKbDescriptionSaved = (payload: { path: string; description: string }) => {
    if (!payload?.path) return
    if (String(lastLoadedKbPath || '') === String(payload.path)) {
        kbDescription.value = String(payload.description || '')
    }
}

/** 版本管理里重命名了知识库 → 更新已加载路径、重建版本列表并选中新名字 */
const handleKbRenamed = async (payload: { oldPath: string; newPath: string; newName: string }) => {
    const norm = (p: string) => String(p || '').replace(/\\/g, '/')
    if (!payload?.newPath) return
    if (lastLoadedKbPath && norm(lastLoadedKbPath) === norm(payload.oldPath)) {
        lastLoadedKbPath = payload.newPath
    }
    await scanKnowledgeBases()
    const idx = knowledgeBases.value.findIndex((k: any) => norm(k.path) === norm(payload.newPath))
    if (idx >= 0) selectedKbIndex.value = idx
}

/** 按路径打开知识库文件（从知识库模块双击 .kb 文件跳转而来） */
const openKbByPath = async (path: string) => {
    if (!path) return
    let idx = knowledgeBases.value.findIndex((f: any) => f.path === path)
    if (idx === -1) {
        // 不在列表里：直接构造条目加入并选中。
        // 不在这里做全工作区扫描（scanKnowledgeBases）——工作区大/含大文件时扫描很慢，
        // 会让「双击 .kb 打开」长时间无反应；后续 init 扫描时会保留这个选中项。
        const label = path.replace(/\\/g, '/').split('/').pop() || path
        const autoCount = knowledgeBases.value.filter((k: any) => k.auto).length
        knowledgeBases.value.splice(autoCount, 0, { path, label, type: 'file', extension: '.kb' })
        idx = autoCount
    }
    selectedKbIndex.value = idx
    viewMode.value = 'qa'
    await loadKnowledgeBases(idx)
}

/** 初始化是否已完成（init 内含工作区文件扫描，期间不让 onActivated 抢先消费打开标记，避免列表重建后丢选中的知识库） */
let kbInitDone = false
const pendingKbCitation = ref<{ kbPath?: string; blockId?: string; filePath?: string; nonce: number } | null>(null)

/** 消费 store.kbPathToOpen 标记并加载对应的知识库文件（文件关联双击 / 知识管理打开 .kb） */
const openExternalKb = async () => {
    const path = store.kbPathToOpen
    if (!path) return
    store.kbPathToOpen = null // 消费标记，避免重复加载
    const label = path.replace(/\\/g, '/').split('/').pop() || path
    const isZhKb = store.locales === 'zh'
    // 显式的外部打开动作：给出可见反馈（面板内手动切换知识库仍只写状态行，避免弹窗刷屏）
    kb_state.value = isZhKb ? `正在加载知识库: ${label} ...` : `Loading knowledge base: ${label} ...`
    try {
        await openKbByPath(path)
        const cur: any = knowledgeBases.value[selectedKbIndex.value]
        const loaded = isKbLoaded.value && cur && String(cur.path || '').toLowerCase() === path.toLowerCase()
        if (loaded) {
            ElMessage.success(isZhKb ? `已打开知识库: ${label}` : `Opened knowledge base: ${label}`)
            await nextTick()
            tryLocatePendingCitation()
            return true
        } else {
            // 未加载成功：把具体原因（loadKnowledgeBases 写入的 kb_state）回显给用户，避免“看起来没反应”
            console.warn('[knowRAG] 外部知识库未加载成功:', path, kb_state.value)
            ElMessage.error(kb_state.value || (isZhKb ? `未能加载知识库: ${label}` : `Failed to load knowledge base: ${label}`))
            return false
        }
    } catch (e: any) {
        console.error('[knowRAG] 打开外部知识库失败:', e)
        kb_state.value = isZhKb ? `打开知识库失败: ${e?.message || e}` : `Failed to open knowledge base: ${e?.message || e}`
        ElMessage.error(kb_state.value)
        return false
    }
}

// 知识库面板打开 .kb 文件后，若本组件已挂载则直接响应
watch(() => store.kbPathToOpen, (val) => {
    if (val) openExternalKb()
})
// P0：主页“知识召回”点来源 → 等目标库加载完 → 定位原切片。
watch(() => store.kbCitationToOpen, (req) => {
    if (!req) return
    pendingKbCitation.value = req
    store.kbCitationToOpen = null
    if (isKbLoaded.value) nextTick(() => tryLocatePendingCitation())
})

function cleanupScrollListener() {
    const container = document.querySelector('.blocks')
    if (container) {
        container.removeEventListener('scroll', handleScroll)
    }
}

// ==================== 本体构建模块 ====================

interface OntologyEntity {
  id: string
  name: string
  type: string
  /** 原始返回类型不是当前 schema 的正式类型时保留为候选（type 则是安全回退的正式类型） */
  typeCandidate?: string
  typeResolution?: 'declared' | 'alias' | 'default' | 'candidate' | 'out-of-scope'
  /** 仅 schema 开启事实抽取的类型保存实体级事实 */
  facts?: KbEntityFact[]
  nodeType: string
  layer: string
  description: string
  associatedBlocks: string[]
  associatedFiles: string[]
  origin?: KbKnowledgeOrigin
  verification?: KbEvidenceVerification
  createdAt?: number
  updatedAt?: number
  reviewedAt?: number
  reviewNote?: string
  descriptionAuthor?: 'human' | 'llm'
  evidence?: KbEvidenceRef[]
  history?: KbReviewEvent[]
}

interface OntologyRelation {
  id: string
  source: string
  target: string
  type: string
  layer: string
  description: string
  sourceBlocks: string[]
  strength?: number
  origin?: KbKnowledgeOrigin
  verification?: KbEvidenceVerification
  createdAt?: number
  updatedAt?: number
  reviewedAt?: number
  reviewNote?: string
  descriptionAuthor?: 'human' | 'llm'
  evidence?: KbEvidenceRef[]
  history?: KbReviewEvent[]
}

const globalEntities = ref<Map<string, OntologyEntity>>(new Map())
const globalRelations = ref<Map<string, OntologyRelation>>(new Map())
const entityToBlocksIndex = ref<Map<string, Set<string>>>(new Map())
const wikiEntities = computed(() => Array.from(globalEntities.value.values()).map((entity) => ({
    id: entity.id,
    name: entity.name,
    type: entity.type,
    description: entity.description,
    facts: entity.facts,
    associatedBlocks: entity.associatedBlocks,
    associatedFiles: entity.associatedFiles,
    evidence: entity.evidence,
})))
const wikiRelations = computed(() => Array.from(globalRelations.value.values()).map((relation) => ({
    id: relation.id,
    source: relation.source,
    target: relation.target,
    type: relation.type,
    description: relation.description,
    sourceBlocks: relation.sourceBlocks,
    evidence: relation.evidence,
})))
const wikiReports = computed(() => (communityReports.value || []).map((report: any) => ({
    communityId: report.communityId,
    title: report.title,
    summary: report.summary,
    findings: report.findings,
    members: report.members,
})))
const wikiCommunityMembers = computed<Record<number, string[]>>(() => {
    const out: Record<number, string[]> = {}
    const communities: any = communityResult.value?.communities
    if (communities && typeof communities.entries === 'function') {
        for (const [id, members] of communities.entries()) {
            out[Number(id)] = Array.isArray(members) ? members.map((x: any) => String(x)) : []
        }
    }
    return out
})
const wikiAutoPages = computed(() => generateKbWikiPages({
    kbName: currentKbDisplayName.value,
    blocks: blocks.value || [],
    entities: wikiEntities.value || [],
    relations: wikiRelations.value || [],
    reports: wikiReports.value || [],
    communityMembers: wikiCommunityMembers.value || {},
    zh: store.locales === 'zh',
    relationTypesText: String(model.value?.ontologyRelationTypes || ''),
}))
/** 还没有 AI/人工生成内容的 Wiki 页；处理面板的编译按钮只处理这些页面。 */
const wikiMissingPages = computed(() => wikiAutoPages.value.filter((page) =>
    page.citations.length > 0 && !getWikiOverride(processingStatusPath.value, page.id)))
const wikiNoSourceCount = computed(() => wikiAutoPages.value.filter((page) => !page.citations.length).length)

// ==================== 卡片视图相关 ====================
const entityCards = ref<Array<{
  id: string
  name: string
  type: string
  typeCandidate?: string
  typeResolution?: string
  facts?: KbEntityFact[]
  description: string
  layer: string
  associatedBlocks: string[]
  associatedFiles: string[]
  origin?: KbKnowledgeOrigin
  verification?: KbEvidenceVerification
  createdAt?: number
  updatedAt?: number
  reviewedAt?: number
  reviewNote?: string
  descriptionAuthor?: 'human' | 'llm'
  evidence?: KbEvidenceRef[]
  history?: KbReviewEvent[]
}>>([])

const selectedEntityForCards = ref<OntologyEntity | null>(null)
const entityCardDetailBlocks = ref<any[]>([])
const showEntityCardDetail = ref(false)

// ==================== 卡片搜索和推理功能 ====================
const cardSearchKeyword = ref('')
const filteredEntityCards = ref<Array<any>>([])

// 批量推理相关状态
const isBatchReasoning = ref(false)
const batchReasoningQueue = ref<Array<any>>([])
const batchReasoningCurrentIndex = ref(0)
const batchReasoningProgress = computed(() => {
    if (batchReasoningQueue.value.length === 0) return 0
    return Math.round((batchReasoningCurrentIndex.value / batchReasoningQueue.value.length) * 100)
})
const batchReasoningProgressText = computed(() => {
    return `${batchReasoningCurrentIndex.value}/${batchReasoningQueue.value.length} (${batchReasoningProgress.value}%)`
})

// 正在推理的卡片ID集合
const reasoningCardsSet = ref<Set<string>>(new Set())
const isReasoningDetail = ref(false)

// 搜索处理
const handleCardSearch = () => {
    const keyword = cardSearchKeyword.value.trim().toLowerCase()
    if (!keyword) {
        filteredEntityCards.value = [...entityCards.value]
        return
    }
    
    filteredEntityCards.value = entityCards.value.filter(card => 
        card.name.toLowerCase().includes(keyword) || 
        card.description.toLowerCase().includes(keyword) ||
        String((card as any).type || '').toLowerCase().includes(keyword) ||
        String((card as any).typeCandidate || '').toLowerCase().includes(keyword)
    )
}

// 批量推理所有卡片
const batchReasoningAllCards = async () => {
    if (isBatchReasoning.value) {
        kb_state.value = store.locales === 'zh' ? '批量推理正在进行中' : 'Batch reasoning is in progress'
        return
    }
    
    // 收集所有需要推理的卡片（描述为"无描述"或为空的）
    batchReasoningQueue.value = filteredEntityCards.value.filter(card => 
        !card.description || card.description === '无描述'
    )
    
    if (batchReasoningQueue.value.length === 0) {
        kb_state.value = store.locales === 'zh' ? '所有实体条目都已有描述' : 'All entities entries already have descriptions'
        return
    }
    
    isBatchReasoning.value = true
    batchReasoningCurrentIndex.value = 0
    
    kb_state.value = store.locales === 'zh' ?
        `开始批量推理 ${batchReasoningQueue.value.length} 个实体条目...` :
        `Starting batch reasoning for ${batchReasoningQueue.value.length} cards...`
    
    for (let i = 0; i < batchReasoningQueue.value.length; i++) {
        if (!isBatchReasoning.value) break
        
        batchReasoningCurrentIndex.value = i + 1
        
        const card = batchReasoningQueue.value[i]
        const fullEntity = globalEntities.value.get(card.name.toLowerCase())
        
        if (fullEntity) {
            await reasonEntityDescription(fullEntity, card)
        }
        
        // 等待一小段时间避免请求过快
        await new Promise(resolve => setTimeout(resolve, 500))
    }
    
    isBatchReasoning.value = false
    batchReasoningQueue.value = []
    batchReasoningCurrentIndex.value = 0
    
    updateEntityCards()
    handleCardSearch()
    
    kb_state.value = store.locales === 'zh' ?
        `批量推理完成！共处理 ${batchReasoningCurrentIndex.value} 个实体条目` :
        `Batch reasoning completed! Processed ${batchReasoningCurrentIndex.value} cards`
}

// 停止批量推理
const stopBatchReasoning = () => {
    isBatchReasoning.value = false
    reasoningCardsSet.value.clear()
    kb_state.value = store.locales === 'zh' ? '批量推理已停止' : 'Batch reasoning stopped'
}

// 从详情页推理
const reasonSingleCardFromDetail = async () => {
    if (!selectedEntityForCards.value || isReasoningDetail.value) return
    await reasonEntityDescription(selectedEntityForCards.value)
    updateEntityCards()
    handleCardSearch()
    
    // 更新详情页显示
    const updatedEntity = globalEntities.value.get(selectedEntityForCards.value.name.toLowerCase())
    if (updatedEntity) {
        selectedEntityForCards.value = updatedEntity
        const relatedBlocks = []
        for (const blockId of updatedEntity.associatedBlocks || []) {
            const block = blocks.value.find((b: any) => b.id === blockId)
            if (block) {
                relatedBlocks.push({
                    ...block,
                    preview: block.A?.substring(0, 200) + (block.A?.length > 200 ? '...' : '')
                })
            }
        }
        entityCardDetailBlocks.value = relatedBlocks
    }
}

// 推理实体描述（基于所有关联切片）
const reasonEntityDescription = async (entity: OntologyEntity, card?: any) => {
    const entityId = entity.id
    const cardId = card?.id || entityId
    Object.assign(entity, knowledgeMetaOf(entity))
    if (entity.descriptionAuthor === 'human' || entity.verification === 'verified' || entity.verification === 'disputed') {
        kb_state.value = store.locales === 'zh'
            ? `“${entity.name}”的描述是人工编辑、已核对或有争议内容，AI 推理不会覆盖；如需重新生成请先恢复为待核对。`
            : `The description of "${entity.name}" is edited, verified or disputed; AI reasoning will not overwrite it.`
        return
    }
    
    reasoningCardsSet.value.add(cardId)
    if (selectedEntityForCards.value?.id === entity.id) {
        isReasoningDetail.value = true
    }
    
    try {
        // 获取所有关联切片的内容；同时保留实际用于推理的 block 列表以供来源校验。
        const associatedBlocksContent: string[] = []
        const usedEvidenceBlocks: any[] = []
        for (const blockId of entity.associatedBlocks || []) {
            const block = blocks.value.find((b: any) => b.id === blockId)
            if (block && block.A) {
                associatedBlocksContent.push(block.A)
                usedEvidenceBlocks.push(block)
            }
        }
        
        if (associatedBlocksContent.length === 0) {
            kb_state.value = store.locales === 'zh' ?
                `实体"${entity.name}"没有关联切片` :
                `Entity "${entity.name}" has no associated blocks`
            return
        }
        
        // 合并内容并限制长度
        let combinedContent = associatedBlocksContent.join('\n\n---\n\n')
        if (combinedContent.length > 8000) {
            combinedContent = combinedContent.substring(0, 8000) + '...'
        }
        
        // 使用 GraphRAG 风格的描述提示词：把该实体的实际类型与说明放在最前，再附可用类型参考。
        const descriptionSchema = getKnowledgeSchema()
        const actualType = resolveKbEntityType(String((entity as any).typeCandidate || entity.type || ''), descriptionSchema, {
          filePaths: entity.associatedFiles || [],
        })
        const actualTypeDesc = actualType.definition?.description ? `${store.locales === 'zh' ? '：' : ': '}${actualType.definition.description}` : ''
        const actualTypeLine = store.locales === 'zh'
          ? `当前实体的类型是「${actualType.type}」${actualTypeDesc}${actualType.candidate ? `（原始类型「${actualType.candidate}」仍为待确认候选）` : ''}。\n`
          : `This entity's type is "${actualType.type}"${actualTypeDesc}${actualType.candidate ? ` (raw type "${actualType.candidate}" is still an unconfirmed candidate)` : ''}.\n`
        const entityTypeDescriptors = actualTypeLine + (formatKnowledgeSchemaForPrompt(descriptionSchema, {
          filePaths: entity.associatedFiles || [],
        }) || model.value.ontologyEntityTypes || '概念、对象、事物、主体、人物、组织、地点等')
        const descriptionPrompt = buildEntityDescriptionPrompt({
          entityName: entity.name,
          entityTypes: entityTypeDescriptors,
          content: combinedContent,
          language: store.locales,
          customPrompt: model.value.entityDescriptionPrompt
        })

        const response = await kbChat([
            { role: 'user', content: descriptionPrompt }
        ])
        
        let description = response.trim()
        description = description.replace(/^["']|["']$/g, '').trim()
        
        if (description.length > 500) {
            description = description.substring(0, 500) + '...'
        }
        
        const now = Date.now()
        entity.description = description
        entity.descriptionAuthor = 'llm'
        entity.origin = entity.origin === 'legacy-unknown' ? 'llm' : entity.origin
        entity.verification = 'unverified'
        entity.createdAt = entity.createdAt || now
        entity.updatedAt = now
        entity.evidence = buildKbEvidenceRefsFromBlocks(usedEvidenceBlocks, entity.name, { at: now, idPrefix: 'ev-description' })
        appendKnowledgeHistory(entity, {
            actor: 'llm', action: 'ai-description-reasoned', to: 'unverified',
            note: `由 ${usedEvidenceBlocks.length} 个关联切片生成；证据为各切片中与实体相关的原文片段`,
        })
        globalEntities.value.set(entity.name.toLowerCase(), entity)
        
        kb_state.value = store.locales === 'zh' ?
            `成功为"${entity.name}"生成描述 (基于${associatedBlocksContent.length}个切片)` :
            `Successfully generated description for "${entity.name}" (based on ${associatedBlocksContent.length} blocks)`
            
    } catch (error) {
        console.error('推理实体描述失败:', error)
        // 失败时保留已有描述和证据，不把错误提示写入知识内容。
        kb_state.value = store.locales === 'zh' ?
            `为"${entity.name}"生成描述失败: ${error}` :
            `Failed to generate description for "${entity.name}": ${error}`
    } finally {
        reasoningCardsSet.value.delete(cardId)
        if (selectedEntityForCards.value?.id === entity.id) {
            isReasoningDetail.value = false
        }
    }
}

const updateEntityCards = () => {
  const cards = []
  for (const entity of globalEntities.value.values()) {
    cards.push({
      id: entity.id,
      name: entity.name,
      type: entity.type || '',
      ...((entity as any).typeCandidate ? { typeCandidate: (entity as any).typeCandidate } : {}),
      ...((entity as any).typeResolution ? { typeResolution: (entity as any).typeResolution } : {}),
      facts: Array.isArray(entity.facts) ? entity.facts : [],
      description: entity.description || '无描述',
      layer: entity.layer,
      associatedBlocks: entity.associatedBlocks || [],
      associatedFiles: entity.associatedFiles || [],
      ...knowledgeMetaOf(entity),
    })
  }
  entityCards.value = cards
  handleCardSearch()
}

const selectEntityCard = (entity: any) => {
  const fullEntity = globalEntities.value.get(entity.name.toLowerCase())
  if (fullEntity) {
    selectedEntityForCards.value = fullEntity
    
    const relatedBlocks = []
    for (const blockId of fullEntity.associatedBlocks || []) {
      const block = blocks.value.find((b: any) => b.id === blockId)
      if (block) {
        relatedBlocks.push({
          ...block,
          preview: block.A?.substring(0, 200) + (block.A?.length > 200 ? '...' : '')
        })
      }
    }
    entityCardDetailBlocks.value = relatedBlocks
    showEntityCardDetail.value = true
  }
}

const closeEntityCardDetail = () => {
  showEntityCardDetail.value = false
  selectedEntityForCards.value = null
  entityCardDetailBlocks.value = []
}

const deleteEntity = async (entity: OntologyEntity) => {
    if (!entity) return
    
    const entityName = entity.name
    const key = entityName.toLowerCase()
    
    // 确认对话框
    try {
      await ElMessageBox.confirm(
        store.locales === 'zh'
          ? `确定要删除实体"${entityName}"及其所有关联关系吗？`
          : `Are you sure you want to delete entity "${entityName}" and all its associations?`,
        store.locales === 'zh' ? '提示' : 'Confirm',
        {
          confirmButtonText: store.locales === 'zh' ? '确定' : 'OK',
          cancelButtonText: store.locales === 'zh' ? '取消' : 'Cancel',
          type: 'warning'
        }
      )
    } catch { return }
    
    // 1. 删除与该实体相关的所有关系
    const relationsToDelete: string[] = []
    for (const [relKey, relation] of globalRelations.value.entries()) {
        if (relation.source === entity.id || relation.target === entity.id) {
            relationsToDelete.push(relKey)
        }
    }
    for (const relKey of relationsToDelete) {
        globalRelations.value.delete(relKey)
    }
    
    // 2. 从全局实体中删除
    globalEntities.value.delete(key)
    
    // 3. 从索引中删除
    entityToBlocksIndex.value.delete(key)
    
    // 4. 如果当前选中的实体是被删除的，关闭详情页
    if (selectedEntityForCards.value?.id === entity.id) {
        closeEntityCardDetail()
    }
    
    // 5. 更新所有视图
    updateOntologyViewer()
    updateEntityCards()
    handleCardSearch()
    
    kb_state.value = store.locales === 'zh' ? 
        `已删除实体"${entityName}"及其 ${relationsToDelete.length} 个关联关系` : 
        `Deleted entity "${entityName}" and its ${relationsToDelete.length} associated relationships`
    
    console.log(`已删除实体: ${entityName}, 关联关系: ${relationsToDelete.length} 个`)
}

const getBlockFileInfo = (block: any) => {
  const file = files.value.find((f: any) => f.path === block.filePath)
  return {
    name: block.label || file?.label || '未知文件',
    extension: block.extension || file?.extension || ''
  }
}

const getFileIcon = (extension: string): string => {
  const icons: Record<string, string> = {
    '.md': 'fa fa-file-text-o',
    '.txt': 'fa fa-file-text-o',
    '.pdf': 'fa fa-file-pdf-o',
    '.docx': 'fa fa-file-word-o',
    '.doc': 'fa fa-file-word-o',
    '.excalidraw': 'fa fa-paint-brush',
    '.drawio': 'fa fa-object-group',
    '.dio': 'fa fa-object-group'
  }
  return icons[extension] || 'fa fa-file-o'
}

const viewBlockContent = (block: any) => {
  viewMode.value = 'slice'
  const blockIndex = blocks.value.findIndex((b: any) => b.id === block.id)
  if (blockIndex !== -1) {
    setTimeout(() => {
      const blockElements = document.querySelectorAll('.block')
      if (blockElements[blockIndex]) {
        blockElements[blockIndex].scrollIntoView({ behavior: 'smooth', block: 'center' })
        ;(blockElements[blockIndex] as HTMLElement).style.border = '2px solid #2196F3'
        setTimeout(() => {
          ;(blockElements[blockIndex] as HTMLElement).style.border = ''
        }, 2000)
      }
    }, 100)
  }
}

const getCurrentOntologyContext = () => {
  const entities = Array.from(globalEntities.value.values()).map(e => ({
    name: e.name,
    type: e.nodeType,
    description: e.description.substring(0, 100)
  }))
  
  const relations = Array.from(globalRelations.value.values()).map(r => {
    let sourceName = r.source
    let targetName = r.target
    for (const [name, entity] of globalEntities.value.entries()) {
      if (entity.id === r.source) sourceName = name
      if (entity.id === r.target) targetName = name
    }
    return { source: sourceName, target: targetName, type: r.type }
  })
  
  return { entities, relations }
}

const buildOntologyFromKnowledgeBase = async (onProgress?: (detail: string) => void) => {
    if (blocks.value.length === 0) {
        kb_state.value = store.locales === 'zh' ? '没有切片数据，请先处理文件' : 'No slice data, please process files first';
        return;
    }
    
    resetIdCounters()

    const filePaths: string[] = Array.from(new Set(blocks.value.map((b: any) => String(b.filePath))))
    buildProgress.value.totalFiles = filePaths.length
    buildProgress.value.isRunning = true
    buildProgress.value.isPaused = false
    buildProgress.value.startTime = Date.now()
    
    if (buildProgress.value.totalBatches === 0) {
        let totalBatches = 0
        for (let i = buildProgress.value.currentFileIndex; i < filePaths.length; i++) {
            const filePath = filePaths[i]
            const fileBlocks = blocks.value.filter((b: any) => b.filePath === filePath)
            const numBatches = Math.ceil(fileBlocks.length / model.value.ontologyBatchSize)
            totalBatches += numBatches
        }
        buildProgress.value.totalBatches = totalBatches
    }
    
    saveBuildProgress()
    
    // batchCounter = 已完成的批次累计（前面文件 + 本文件已完成），恢复时从该值续算
    let batchCounter = buildProgress.value.currentBatchIndex
    
    for (let i = buildProgress.value.currentFileIndex; i < filePaths.length; i++) {
        while (buildProgress.value.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 100))
            if (!buildProgress.value.isRunning) return
        }
        // 取消检查：停止/清空本体会把 isRunning 置 false，这里立即退出，避免后台继续把剩余批次跑完（重建已清空的数据）
        if (!buildProgress.value.isRunning) return
        
        const filePath = filePaths[i]
        buildProgress.value.currentFileIndex = i
        await processSingleFileWithBatchProgress(filePath, i, filePaths.length, batchCounter, onProgress)
        
        const fileBlocks = blocks.value.filter((b: any) => b.filePath === filePath)
        const numBatches = Math.ceil(fileBlocks.length / model.value.ontologyBatchSize)
        batchCounter += numBatches
        buildProgress.value.currentBatchIndex = batchCounter
        // 关键修复：处理完该文件后，把 currentFileIndex 前移到「下一个文件」并清零批内进度，
        // 使暂停/保存后恢复不会重复处理已完成文件（旧实现停在已处理文件 → 重复计数出现 20/19）
        buildProgress.value.currentFileIndex = i + 1
        buildProgress.value.currentBatchInFile = 0
        saveBuildProgress()
    }
    
    updateOntologyViewer()
    updateEntityCards()
    
    buildProgress.value.isRunning = false
    buildProgress.value.isPaused = false
    clearBuildProgress()
    
    const doneMsg = store.locales === 'zh' ?
        `本体构建完成！共 ${globalEntities.value.size} 个实体节点，${globalRelations.value.size} 个关系` :
        `Ontology built! ${globalEntities.value.size} entity nodes, ${globalRelations.value.size} relations`
    kb_state.value = doneMsg
    onProgress?.(doneMsg)
}

const processSingleFileWithBatchProgress = async (filePath: string, fileIndex: number, totalFiles: number, startBatchIndex: number, onProgress?: (detail: string) => void) => {
    const fileName = filePath.split('/').pop() || filePath
    const fileBlocks = blocks.value.filter((b: any) => b.filePath === filePath)
    
    if (fileBlocks.length === 0) {
        console.warn(`文件 ${fileName} 没有切片`)
        return
    }
    
    const BATCH_SIZE = model.value.ontologyBatchSize
    const batches = []
    for (let i = 0; i < fileBlocks.length; i += BATCH_SIZE) {
        batches.push(fileBlocks.slice(i, i + BATCH_SIZE))
    }
    
    buildProgress.value.totalBatchesInFile = batches.length
    // 同文件恢复：若暂停时正处理的就是本文件且批内进度 >0，则从该批继续，
    // 避免整个文件从头重跑（会叠加批次号导致越界，如 20/19）
    const resumeInFile = (buildProgress.value.currentFileIndex === fileIndex && buildProgress.value.currentBatchInFile > 0)
        ? Math.min(buildProgress.value.currentBatchInFile, batches.length)
        : 0
    buildProgress.value.currentBatchInFile = resumeInFile
    
    for (let batchIdx = resumeInFile; batchIdx < batches.length; batchIdx++) {
        while (buildProgress.value.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 100))
            if (!buildProgress.value.isRunning) return
        }
        // 取消检查：停止/清空本体后不再继续处理本文件的剩余批次
        if (!buildProgress.value.isRunning) return
        
        buildProgress.value.currentBatchInFile = batchIdx + 1
        buildProgress.value.currentBatchIndex = startBatchIndex + batchIdx
        saveBuildProgress()
        
        kb_state.value = store.locales === 'zh' ?
            `构建本体: 文件 ${fileIndex+1}/${totalFiles} (${fileName}) - 批次 ${batchIdx+1}/${batches.length}` :
            `Building ontology: file ${fileIndex+1}/${totalFiles} (${fileName}) - batch ${batchIdx+1}/${batches.length}`
        onProgress?.(store.locales === 'zh' ? `第 ${startBatchIndex + batchIdx + 1}/${buildProgress.value.totalBatches} 批` : `Batch ${startBatchIndex + batchIdx + 1}/${buildProgress.value.totalBatches}`)
        
        const batch = batches[batchIdx]
        
        const batchContent = batch.map((b: any) => b.A).join('\n\n---\n\n')
        const currentContext = getCurrentOntologyContext()
        const batchResult = await extractOntologyFromBatch(batchContent, batch, currentContext)
        
        if (batchResult.entities.length > 0) {
            await mergeEntitiesToGlobal(batchResult.entities, filePath, batch)
        }
        
        if (batchResult.relations.length > 0) {
            await mergeRelationsToGlobal(batchResult.relations, filePath, batch)
        }
        
        if (batchResult.entities.length > 0 || batchResult.relations.length > 0) {
            updateOntologyViewer()
            updateEntityCards()
        }
    }
}

const tryLocatePendingCitation = () => {
    const req = pendingKbCitation.value
    if (!req) return false
    const loadedPath = String(currentKbPath.value || lastLoadedKbPath || '')
    if (req.kbPath && loadedPath && loadedPath.toLowerCase() !== req.kbPath.toLowerCase()) return false
    if (!isKbLoaded.value || !blocks.value.length) return false
    const target = blocks.value.find((b: any) => b.id === req.blockId)
    if (!target) {
        pendingKbCitation.value = null
        kb_state.value = store.locales === 'zh'
            ? '原切片已不在当前知识库中（可能已重新切片或来自旧版本），无法定位。'
            : 'The original slice is no longer in this knowledge base.'
        ElMessage.warning(kb_state.value)
        return false
    }
    const idx = blocks.value.findIndex((b: any) => b.id === target.id)
    documentName.value = '全部'
    sliceSearchKeyword.value = ''
    // 切片列表分 40 条一页：目标在已加载范围外时先扩到目标位置，再滚动高亮。
    displayedCount.value = Math.max(displayedCount.value, idx + 1)
    viewMode.value = 'slice'
    pendingKbCitation.value = null
    nextTick(() => setTimeout(() => viewBlockContent(target), 80))
    return true
}

const extractOntologyFromBatch = async (content: string, blocks: any[], contextOntology?: { entities: any[], relations: any[] }) => {
    if (!content.trim()) return { entities: [], relations: [] }
    
    // 构建上下文提示 - GraphRAG 风格的已有知识注入
    let contextPrompt = ''
    if (contextOntology && (contextOntology.entities.length > 0 || contextOntology.relations.length > 0)) {
        const topEntities = contextOntology.entities.slice(0, 50)
        const topRelations = contextOntology.relations.slice(0, 30)
        
        contextPrompt = `
## 已构建的本体（请在此基础上扩展）

### 已有实体节点：
${topEntities.map((e: any) => `- ${e.name}`).join('\n')}

### 已有关系：
${topRelations.map((r: any) => `- ${r.source} → ${r.target} (${r.type})`).join('\n')}

### 要求：
1. 如果遇到与已有节点相似的实体，请使用相同的名称
2. 不要创建重复的节点
3. 新节点可以与已有节点建立关系
`
    }
    
    const entityTypes = formatKnowledgeSchemaForPrompt(getKnowledgeSchema(), {
      filePath: blocks[0]?.filePath || '',
      fileName: blocks[0]?.label || '',
      extension: blocks[0]?.extension || '',
    }) || model.value.ontologyEntityTypes || '概念、对象、事物、主体、人物、组织、地点等'
    const relationTypes = model.value.ontologyRelationTypes || DEFAULT_KB_RELATION_TYPES_TEXT

    // 使用 GraphRAG 风格的提示词构建
    const systemPrompt = buildExtractionSystemPrompt({
      entityTypes,
      relationTypes,
      contextPrompt,
      language: store.locales
    })

    // 更宽容的 JSON 解析：剥 Markdown 围栏、按首尾 {} 截取、去注释与尾逗号后多次尝试
    const parseOntologyJsonLenient = (raw: string): any | null => {
      if (!raw) return null
      let s = String(raw).trim()
      const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
      if (fence) s = fence[1].trim()
      const a = s.indexOf('{')
      const b = s.lastIndexOf('}')
      if (a < 0 || b <= a) return null
      s = s.slice(a, b + 1)
      const stripped = s
        .replace(/\/\*[\s\S]*?\*\//g, '')          // 去块注释 /* ... */
        .replace(/^\s*\/\/.*$/gm, '')              // 去整行注释 // ...
      const noTrail = stripped.replace(/,\s*([}\]])/g, '$1')  // 去尾逗号 ,]
      for (const t of [s, stripped, noTrail]) {
        try { return JSON.parse(t) } catch { /* 尝试下一种 */ }
      }
      return null
    }

    // 自动重试：模型输出偶发非合法 JSON 时，重试多次并提醒只输出严格 JSON
    const MAX_ATTEMPTS = 3
    let lastErr: any = null
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        // 原文必须带稳定 blockId 交给模型；evidence.quote 之后会被逐条验证确实存在于对应切片。
        const evidenceInput = blocks.map((b: any) => `[blockId: ${b.id}]\n${String(b.A || '')}`).join('\n\n---\n\n')
        const userContent = (evidenceInput || content).substring(0, 8000) + (attempt > 1
          ? `\n\n[注意] 你上一次的输出不是合法 JSON。请只输出一个严格合法的 JSON 对象：{"entities":[{"name":"实体名","type":"类型","description":"描述","evidence":[{"blockId":"上面给出的 blockId","quote":"该块中逐字连续的原文"}]}],"relations":[{"source":"源实体","target":"目标实体","type":"关系code","description":"描述","strength":5,"evidence":[{"blockId":"上面给出的 blockId","quote":"明确陈述该关系的原文"}]}]}。找不到原文依据时 evidence 用 []。不要 Markdown 代码围栏、不要注释、不要任何其它文字。`
          : '')
        const response = await kbChat([
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
        ])
        const result = parseOntologyJsonLenient(response)
        if (result && typeof result === 'object') {
          // 验证实体 - 需要名称和类型
          const validEntities: ExtractedEntity[] = (result.entities || []).filter((e: any) => 
              e.name && typeof e.name === 'string' && e.name.trim().length > 0
          ).map((e: any) => ({
              name: e.name.trim(),
              type: e.type || '概念',
              description: (e.description || '').trim(),
              evidence: Array.isArray(e.evidence) ? e.evidence : [],
              facts: Array.isArray(e.facts) ? e.facts : [],
          }))
          
          // 验证关系 - 需要源、目标和类型
          const relationDefinitionText = String(model.value?.ontologyRelationTypes || '')
          const validRelations: ExtractedRelation[] = (result.relations || []).filter((r: any) => 
              r.source && typeof r.source === 'string' && r.source.trim().length > 0 &&
              r.target && typeof r.target === 'string' && r.target.trim().length > 0
          ).map((r: any) => {
              const rawType = String(r.type || '').trim()
              // 模型可能输出中文名称/别名/大小写变体：归一到定义中的稳定 code
              const type = canonicalizeKbRelationType(relationDefinitionText, rawType) || normalizeKbRelationCode(rawType) || 'related_to'
              return {
                  source: r.source.trim(),
                  target: r.target.trim(),
                  type,
                  description: (r.description || '').trim(),
                  strength: Math.min(10, Math.max(1, Math.round(r.strength || 5))),
                  evidence: Array.isArray(r.evidence) ? r.evidence : []
              }
          })
          
          // 如果有新增实体不在当前实体列表中，保留关系（可能在全局中有）
          return { entities: validEntities, relations: validRelations }
        }
        lastErr = new Error('输出中未找到合法 JSON')
        console.warn(`本体批次解析失败，正在重试 ${attempt}/${MAX_ATTEMPTS}...`)
      } catch (error) {
        lastErr = error
        console.warn(`本体批次提取失败，正在重试 ${attempt}/${MAX_ATTEMPTS}:`, error)
      }
    }
    
    console.error('批次提取失败（已自动重试仍失败）:', lastErr)
    return { entities: [], relations: [] }
}

const calculateStringSimilarity = (str1: string, str2: string): number => {
    if (str1 === str2) return 1.0
    if (str1.includes(str2) || str2.includes(str1)) return 0.8
    
    const longer = str1.length > str2.length ? str1 : str2
    const shorter = str1.length > str2.length ? str2 : str1
    
    if (longer.length === 0) return 1.0
    
    const editDistance = (a: string, b: string): number => {
        const matrix = []
        for (let i = 0; i <= b.length; i++) {
            matrix[i] = [i]
        }
        for (let j = 0; j <= a.length; j++) {
            matrix[0][j] = j
        }
        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1]
                } else {
                    matrix[i][j] = Math.min(
                        matrix[i - 1][j - 1] + 1,
                        matrix[i][j - 1] + 1,
                        matrix[i - 1][j] + 1
                    )
                }
            }
        }
        return matrix[b.length][a.length]
    }
    
    const distance = editDistance(longer, shorter)
    return (longer.length - distance) / longer.length
}

const mergeEntitiesToGlobal = async (newEntities: ExtractedEntity[], filePath: string, fileBlocks: any[]): Promise<number> => {
    let addedCount = 0
    const now = Date.now()
    
    for (const newEntity of newEntities) {
        if (!newEntity.name || typeof newEntity.name !== 'string') {
            console.warn(`实体名称无效，跳过:`, newEntity)
            continue
        }
        
        const key = newEntity.name.toLowerCase()
        const existing = globalEntities.value.get(key)
        const evidenceResult = buildKbEvidenceRefs(newEntity.evidence, fileBlocks, { at: now, idPrefix: 'ev-entity' })
        const schema = getKnowledgeSchema()
        const sourceCtx = { filePath }
        const rawType = String(newEntity.type || '').trim()
        const resolved = resolveKbEntityType(rawType, schema, sourceCtx)
        // 候选/越界类型先隔离：即使回退类型的 extractFacts=true，也不为未知类型保存事实，批准后重抽取再生效。
        const factsAllowed = resolved.status !== 'candidate' && resolved.status !== 'out-of-scope' && resolved.definition?.extractFacts === true
        const facts = normalizeKbEntityFacts(newEntity.facts, factsAllowed)
        
        const matchedBlockIds: string[] = []
        for (const block of fileBlocks) {
            if (block.A && block.A.includes(newEntity.name)) {
                matchedBlockIds.push(block.id)
            }
            if (block.Q && block.Q !== '问题未推理' && block.Q.includes(newEntity.name)) {
                if (!matchedBlockIds.includes(block.id)) {
                    matchedBlockIds.push(block.id)
                }
            }
        }
        for (const ref of evidenceResult.refs) {
            if (!matchedBlockIds.includes(ref.blockId)) matchedBlockIds.push(ref.blockId)
        }
        // 模型有时没有返回可校验的 quote，但实体确实是从这个文件抽出的。
        // 只要文件有原文，就从命中的切片（找不到命中时取该文件切片）补出可回查的证据。
        let evidenceRefs = evidenceResult.refs
        if (!evidenceRefs.length && fileBlocks.length) {
            const matchedBlocks = fileBlocks.filter((b: any) => matchedBlockIds.includes(String(b.id)))
            evidenceRefs = buildKbEvidenceRefsFromBlocks(matchedBlocks.length ? matchedBlocks : fileBlocks, newEntity.name, {
                at: now,
                idPrefix: 'ev-entity-file',
                maxItems: matchedBlocks.length ? 4 : 2,
                maxQuote: 240,
            })
        }
        for (const ref of evidenceRefs) {
            if (!matchedBlockIds.includes(ref.blockId)) matchedBlockIds.push(ref.blockId)
        }
        
        if (matchedBlockIds.length === 0) {
            // 方案 A（更严）：字面零命中不再丢弃——保留该概念为孤立实体节点，避免推理出的概念凭空消失，便于后续手动补关联
            console.warn(`实体 "${newEntity.name}" 未在切片文本中字面命中，已保留为孤立概念（无关联切片）`)
        }
        
        if (!existing) {
            const entity: OntologyEntity = {
                id: shortId('entity'),
                name: newEntity.name,
                type: resolved.type,
                ...(resolved.status === 'candidate' || resolved.status === 'out-of-scope'
                    ? { typeCandidate: String(resolved.candidate || rawType), typeResolution: resolved.status }
                    : { typeResolution: resolved.status }),
                facts,
                nodeType: 'entity',
                layer: 'data',
                description: newEntity.description || '',
                associatedBlocks: matchedBlockIds,
                associatedFiles: [filePath],
                ...newKnowledgeMeta('llm', {
                    createdAt: now,
                    updatedAt: now,
                    descriptionAuthor: 'llm',
                    evidence: evidenceRefs,
                    history: [{
                        at: now,
                        actor: 'llm',
                        action: 'extracted',
                        note: `${resolved.status === 'candidate' || resolved.status === 'out-of-scope' ? `原始类型「${resolved.candidate || rawType}」作为候选，暂归「${resolved.type}」` : `类型「${resolved.type}」${resolved.status === 'alias' ? '（别名规范化）' : ''}`}${evidenceResult.rejected ? `；${evidenceResult.rejected} 条摘录未通过原文校验，已忽略` : ''}${facts.length ? `；抽取 ${facts.length} 条事实` : ''}`,
                    }],
                }),
            }
            globalEntities.value.set(key, entity)
            addedCount++
        } else {
            Object.assign(existing, knowledgeMetaOf(existing))
            if (!Array.isArray(existing.evidence)) existing.evidence = []
            if (!Array.isArray(existing.history)) existing.history = []
            const beforeVerification = existing.verification
            const protectedDescription = existing.descriptionAuthor === 'human'
                || existing.verification === 'verified' || existing.verification === 'disputed'
            let descriptionUpdated = false
            let newAssociations = 0
            for (const blockId of matchedBlockIds) {
                if (!existing.associatedBlocks.includes(blockId)) {
                    existing.associatedBlocks.push(blockId)
                    newAssociations++
                }
            }
            
            if (!existing.associatedFiles.includes(filePath)) {
                existing.associatedFiles.push(filePath)
            }
            
            // 重新抽取只更新未核对的 AI 描述；人工编辑、已核对或有争议的内容必须保留。
            if (!protectedDescription && newEntity.description && newEntity.description.length > existing.description.length) {
                existing.description = newEntity.description
                existing.descriptionAuthor = 'llm'
                existing.origin = existing.origin === 'legacy-unknown' ? 'llm' : existing.origin
                existing.verification = 'unverified'
                existing.createdAt = existing.createdAt || now
                existing.updatedAt = now
                appendKnowledgeHistory(existing, { actor: 'llm', action: 'ai-description-updated', from: beforeVerification, to: 'unverified', note: '更详细的新抽取描述' })
                descriptionUpdated = true
            } else if (protectedDescription && newEntity.description && newEntity.description !== existing.description) {
                appendKnowledgeHistory(existing, { actor: 'llm', action: 'ai-candidate-skipped', note: '人工编辑/已核对/有争议的描述未被重新抽取覆盖' })
            }
            
            // 类型按 schema 规范化：未知/越界类型记为候选，不静默成为正式类型。
            const existingCandidate = String((existing as any).typeCandidate || '')
            if (resolved.status === 'candidate' || resolved.status === 'out-of-scope') {
                if (!existingCandidate && (existing.type === 'entity' || existing.type === schema.defaultType)) {
                    existing.type = resolved.type
                    ;(existing as any).typeCandidate = String(resolved.candidate || rawType)
                    ;(existing as any).typeResolution = resolved.status
                }
            } else if (resolved.status === 'declared' || resolved.status === 'alias') {
                if (!existingCandidate && (existing.type === 'entity' || existing.type === schema.defaultType || existing.type === '概念')) {
                    existing.type = resolved.type
                    ;(existing as any).typeResolution = resolved.status
                } else if (existingCandidate) {
                    // 新批次明确使用了已声明类型：候选可升级为正式类型
                    existing.type = resolved.type
                    delete (existing as any).typeCandidate
                    ;(existing as any).typeResolution = resolved.status
                }
            } else if (!existingCandidate && (existing.type === 'entity' || existing.type === '概念')) {
                existing.type = resolved.type
                ;(existing as any).typeResolution = resolved.status
            }
            if (facts.length) {
                const merged = normalizeKbEntityFacts([...(Array.isArray(existing.facts) ? existing.facts : []), ...facts], true)
                if (merged.length !== (existing.facts?.length || 0)) {
                    existing.facts = merged
                    existing.updatedAt = now
                    appendKnowledgeHistory(existing, { actor: 'llm', action: 'facts-extracted', note: `合并实体事实 ${facts.length} 条（类型允许事实抽取）` })
                }
            }

            // 未被保护时证据只增不减；同一 blockId+引文+版本自动去重。
            if (!protectedDescription && evidenceRefs.length) {
                const seen = new Set(existing.evidence.map((r) => `${r.blockId}\u0000${r.quote}\u0000${r.blockHash}`))
                let addedEvidence = 0
                for (const ref of evidenceRefs) {
                    const sig = `${ref.blockId}\u0000${ref.quote}\u0000${ref.blockHash}`
                    if (!seen.has(sig)) { existing.evidence.push(ref); seen.add(sig); addedEvidence++ }
                }
                if (addedEvidence) {
                    existing.updatedAt = now
                    appendKnowledgeHistory(existing, { actor: 'llm', action: 'evidence-added', note: `新增 ${addedEvidence} 条证据${evidenceResult.rejected ? `；${evidenceResult.rejected} 条未通过原文校验` : ''}` })
                }
            }
            if (descriptionUpdated) existing.descriptionAuthor = 'llm'
            
            globalEntities.value.set(key, existing)
        }
        
        // 更新 entityToBlocksIndex
        if (!entityToBlocksIndex.value.has(key)) {
            entityToBlocksIndex.value.set(key, new Set())
        }
        for (const blockId of matchedBlockIds) {
            entityToBlocksIndex.value.get(key)!.add(blockId)
        }
    }
    
    refreshKnowledgeSchemaCandidates(getKnowledgeSchema())
    updateEntityCards()
    return addedCount
}

const mergeRelationsToGlobal = async (newRelations: ExtractedRelation[], filePath: string, fileBlocks: any[] = []): Promise<number> => {
    let addedCount = 0
    const now = Date.now()
    
    for (const newRel of newRelations) {
        const sourceKey = newRel.source?.toLowerCase()
        const targetKey = newRel.target?.toLowerCase()
        
        let sourceEntity = globalEntities.value.get(sourceKey)
        let targetEntity = globalEntities.value.get(targetKey)
        
        if (!sourceEntity) {
            for (const [name, entity] of globalEntities.value.entries()) {
                if (name === sourceKey || calculateStringSimilarity(name, sourceKey) > 0.7) {
                    sourceEntity = entity
                    break
                }
            }
        }
        
        if (!targetEntity) {
            for (const [name, entity] of globalEntities.value.entries()) {
                if (name === targetKey || calculateStringSimilarity(name, targetKey) > 0.7) {
                    targetEntity = entity
                    break
                }
            }
        }
        
        if (!sourceEntity || !targetEntity) {
            continue
        }
        // 候选类型的实体尚未成为正式知识：不写入正式关系，批准类型后重新抽取即可建立。
        if ((sourceEntity as any).typeCandidate || (targetEntity as any).typeCandidate) {
            console.warn(`跳过关系 ${sourceEntity.name} -[${newRel.type || 'related_to'}]-> ${targetEntity.name}：端点仍是候选类型`)
            continue
        }
        
        const relationDefinitionText = String(model.value?.ontologyRelationTypes || '')
        const rawRelationType = String(newRel.type || 'related_to').trim() || 'related_to'
        const relationType = canonicalizeKbRelationType(relationDefinitionText, rawRelationType)
            || normalizeKbRelationCode(rawRelationType)
            || 'related_to'
        // 类型的“允许关系”是硬约束：源、目标任一不允许就不写入关系（包括证据）。
        if (!isKbRelationAllowed(getKnowledgeSchema(), relationType, sourceEntity.type, targetEntity.type)) {
            console.warn(`跳过关系 ${sourceEntity.name}(${sourceEntity.type}) -[${relationType}]-> ${targetEntity.name}(${targetEntity.type})：不在类型允许的关系中`)
            continue
        }
        const relKey = `${sourceEntity.id}|${targetEntity.id}|${relationType}`
        const evidenceResult = buildKbEvidenceRefs(newRel.evidence, fileBlocks, { at: now, idPrefix: 'ev-relation' })
        const refs = evidenceResult.refs
        
        if (!globalRelations.value.has(relKey)) {
            const relation: OntologyRelation = {
                id: shortId('relation'),
                source: sourceEntity.id,
                target: targetEntity.id,
                type: relationType,
                layer: 'data',
                description: newRel.description || '',
                sourceBlocks: Array.from(new Set(refs.map((r) => r.blockId))),
                strength: newRel.strength,
                ...newKnowledgeMeta('llm', {
                    createdAt: now,
                    updatedAt: now,
                    descriptionAuthor: 'llm',
                    evidence: refs,
                    history: [{
                        at: now,
                        actor: 'llm',
                        action: 'extracted',
                        note: `${relationType}${evidenceResult.rejected ? `；${evidenceResult.rejected} 条摘录未通过原文校验，已忽略` : ''}`,
                    }],
                }),
            }
            globalRelations.value.set(relKey, relation)
            addedCount++
        } else {
            // 同一组实体+类型的关系：证据只增不减；描述更新仍保护人工核对过的内容。
            const existingRel = globalRelations.value.get(relKey)!
            Object.assign(existingRel, knowledgeMetaOf(existingRel))
            if (!Array.isArray(existingRel.evidence)) existingRel.evidence = []
            if (!Array.isArray(existingRel.history)) existingRel.history = []
            if (!existingRel.sourceBlocks) existingRel.sourceBlocks = []
            const beforeVerification = existingRel.verification
            const protectedDescription = existingRel.descriptionAuthor === 'human'
                || existingRel.verification === 'verified' || existingRel.verification === 'disputed'
            let changed = false
            for (const ref of refs) {
                if (!existingRel.evidence.some((r) => r.blockId === ref.blockId && r.quote === ref.quote && r.blockHash === ref.blockHash)) {
                    existingRel.evidence.push(ref); changed = true
                }
                if (!existingRel.sourceBlocks.includes(ref.blockId)) existingRel.sourceBlocks.push(ref.blockId)
            }
            if (changed) appendKnowledgeHistory(existingRel, { actor: 'llm', action: 'evidence-added', note: `新增原文证据${evidenceResult.rejected ? `；${evidenceResult.rejected} 条未通过原文校验` : ''}` })
            if (!protectedDescription && newRel.description && newRel.description.length > existingRel.description.length) {
                existingRel.description = newRel.description
                existingRel.descriptionAuthor = 'llm'
                existingRel.origin = existingRel.origin === 'legacy-unknown' ? 'llm' : existingRel.origin
                existingRel.verification = 'unverified'
                existingRel.updatedAt = now
                appendKnowledgeHistory(existingRel, { actor: 'llm', action: 'ai-description-updated', from: beforeVerification, to: 'unverified', note: '更详细的新抽取描述' })
                changed = true
            } else if (protectedDescription && newRel.description && newRel.description !== existingRel.description) {
                appendKnowledgeHistory(existingRel, { actor: 'llm', action: 'ai-candidate-skipped', note: '人工编辑/已核对/有争议的关系描述未被重新抽取覆盖' })
                changed = true
            }
            if (newRel.strength) existingRel.strength = Math.max(existingRel.strength || 0, newRel.strength)
            if (changed) { existingRel.updatedAt = now; globalRelations.value.set(relKey, existingRel) }
        }
    }
    
    return addedCount}

// ==================== 手动连线（本体图：概念 ↔ 概念，由大模型判定关系类型） ====================
const findEntityByIdInGlobal = (id: string): any => {
    for (const e of globalEntities.value.values()) if (e.id === id) return e
    return null
}
const relationZhLabel = (t: string): string => {
    return getKbRelationDisplayName(t, store.locales === 'zh', String(model.value?.ontologyRelationTypes || ''))
}
const allowedRelationCodes = (): string[] => {
    return parseKbRelationCodes(String(model.value?.ontologyRelationTypes || ''))
}
const extractJsonObject = (raw: string): any | null => {
    if (!raw) return null
    const a = raw.indexOf('{'); const b = raw.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    try { return JSON.parse(raw.slice(a, b + 1)) } catch { return null }
}
/** 大模型判定 A、B 两个概念之间的关系类型（仅概念之间；由本体图手动连线调用） */
const inferManualRelationType = async (A: any, B: any): Promise<{ type: string; reversed: boolean; description: string } | null> => {
    const schema = getKnowledgeSchema()
    const codes = allowedRelationCodes().filter((code) => isKbRelationAllowed(schema, code, A.type, B.type))
    if (!codes.length) return null
    const definitions = String(model.value?.ontologyRelationTypes || '')
    const prompt = (store.locales == 'zh'
        ? `你是一名本体建模专家。下面给出两个知识实体（概念）：\nA：「${A.name}」${A.description ? `\n描述：${String(A.description).slice(0, 200)}` : ''}\nB：「${B.name}」${B.description ? `\n描述：${String(B.description).slice(0, 200)}` : ''}\n\n请判断 A 与 B 之间是否存在有意义的本体关系。若存在，从以下允许的关系类型中选择最贴切的一个：\n${definitions}\n\n默认方向为 A → B；若该关系更自然的方向是 B → A，请设 reversed=true。若无合适关系，type 填 "none"。\n只输出 JSON：{"type":"关系code或none","reversed":true或false,"description":"≤25字的一句话中文说明"}，不要其它文字。`
        : `You are an ontology modeling expert. Two knowledge entities (concepts):\nA: "${A.name}"${A.description ? `\nDescription: ${String(A.description).slice(0, 200)}` : ''}\nB: "${B.name}"${B.description ? `\nDescription: ${String(B.description).slice(0, 200)}` : ''}\n\nDecide whether a meaningful ontology relation exists between A and B. If so pick the best type from: ${codes.join(', ')}.\nDefault direction is A → B; set reversed=true if B → A is more natural. If none fits, set type to "none".\nOutput ONLY JSON: {"type":"code or none","reversed":true/false,"description":"short one-line reason"}.\n`)
    try {
        const out = await kbChat([{ role: 'user', content: prompt }])
        const obj = extractJsonObject(out || '')
        if (!obj) return null
        const rawType = String(obj.type || '').trim()
        if (!rawType || rawType === 'none') return null
        const canonical = canonicalizeKbRelationType(definitions, rawType) || normalizeKbRelationCode(rawType)
        const type = canonical && canonical !== 'none'
            ? (codes.includes(canonical) ? canonical : (codes.includes('related_to') ? 'related_to' : ''))
            : ''
        if (!type) return null
        return { type, reversed: obj.reversed === true, description: String(obj.description || '').trim().slice(0, 60) }
    } catch (e) { console.error('手动连线判型失败:', e); return null }
}
/** 本体图手动连线：两个概念节点 → 大模型判型 → 写入本体关系（随 .kb 保存） */
const handleManualLink = async (payload: { source: any; target: any }) => {
    const A = findEntityByIdInGlobal(payload.source?.id)
    const B = findEntityByIdInGlobal(payload.target?.id)
    if (!A || !B) { kb_state.value = store.locales == 'zh' ? '连线失败：节点不存在（请先构建本体）' : 'Link failed: node not found (build the ontology first)'; return }
    if (A.id === B.id) return
    if ((A as any).typeCandidate || (B as any).typeCandidate) {
        kb_state.value = store.locales == 'zh' ? '候选类型的实体尚未确认，不能建立正式关系；请先在设置 → 知识类型 Schema 中批准或忽略候选' : 'Candidate-type entities cannot form official relations until their type is approved or ignored in Settings → Knowledge type schema'
        return
    }
    for (const rel of globalRelations.value.values()) {
        if ((rel.source === A.id && rel.target === B.id) || (rel.source === B.id && rel.target === A.id)) {
            kb_state.value = store.locales == 'zh' ? `「${A.name}」与「${B.name}」之间已有连线` : `"${A.name}" and "${B.name}" are already linked`
            return
        }
    }
    kb_state.value = store.locales == 'zh' ? `正在判断「${A.name}」↔「${B.name}」的连线类型…` : `Deciding relation type between "${A.name}" and "${B.name}"…`
    const info = await inferManualRelationType(A, B)
    if (!info) { kb_state.value = store.locales == 'zh' ? '大模型判定两者之间无合适关系，未连线' : 'LLM found no meaningful relation — not linked'; return }
    const source = info.reversed ? B : A
    const target = info.reversed ? A : B
    if (!isKbRelationAllowed(getKnowledgeSchema(), info.type, source.type, target.type)) {
        kb_state.value = store.locales == 'zh'
            ? `类型规则不允许「${source.type}」-${info.type}-「${target.type}」，未写入关系`
            : `The type schema does not allow ${source.type} -${info.type}-> ${target.type}; relation not saved`
        return
    }
    const key = `${source.id}|${target.id}|${info.type}`
    if (globalRelations.value.has(key)) { kb_state.value = store.locales == 'zh' ? '该连线已存在' : 'That link already exists'; return }
    globalRelations.value.set(key, {
        id: shortId('relation'), source: source.id, target: target.id, type: info.type, layer: 'data',
        description: info.description || '', sourceBlocks: [], descriptionAuthor: 'llm',
        ...newKnowledgeMeta('llm', {
            history: [{ at: Date.now(), actor: 'llm', action: 'manual-link', note: '由模型根据两个实体的描述推断；没有原文直接证据' }],
        }),
    })
    updateOntologyViewer()
    kb_state.value = store.locales == 'zh' ? `已连线：${A.name} → ${B.name}（${relationZhLabel(info.type)}${info.reversed ? ' · 反向' : ''}）` : `Linked: ${A.name} → ${B.name} (${relationZhLabel(info.type)})`
}

const updateOntologyViewer = () => {
    const nodes: any[] = []
    const edges: any[] = []
    const communityAssign = communityResult.value?.assignments
    
    for (const entity of globalEntities.value.values()) {
        // 复用已有节点坐标，避免整图重置闪烁（新增节点用随机初始坐标）
        const cached = ontologyNodePosCache.get(entity.id)
        nodes.push({
            id: entity.id,
            name: entity.name,
            type: entity.nodeType,
            entityType: entity.type || '',
            entityTypeCandidate: (entity as any).typeCandidate || '',
            entityTypeResolution: (entity as any).typeResolution || '',
            facts: Array.isArray(entity.facts) ? entity.facts : [],
            layer: entity.layer,
            description: entity.description,
            associatedBlocks: entity.associatedBlocks || [],
            associatedFiles: entity.associatedFiles || [],
            origin: entity.origin,
            verification: entity.verification,
            evidence: entity.evidence || [],
            history: entity.history || [],
            communityId: communityAssign?.get(entity.id) ?? -1,
            size: 20,
            x: cached ? cached.x : (Math.random() * 800),
            y: cached ? cached.y : (Math.random() * 600)
        })
    }
    
    for (const relation of globalRelations.value.values()) {
        const meta = knowledgeMetaOf(relation)
        const trust = kbTrustStatus(meta, blocks.value)
        edges.push({
            id: relation.id,
            source: relation.source,
            target: relation.target,
            type: relation.type,
            layer: relation.layer,
            description: relation.description || '',
            origin: meta.origin,
            verification: meta.verification,
            evidence: meta.evidence,
            history: meta.history,
            strength: relation.strength,
            evidenceHealth: trust.health,
            trustStatus: trust.status,
            evidenceCount: trust.evidenceCount,
        })
    }
    
    // 更新坐标缓存（仅保留当前仍存在的节点）
    ontologyNodePosCache.clear()
    for (const n of nodes) {
        ontologyNodePosCache.set(n.id, { x: n.x, y: n.y })
    }
    
    ontologyData.value.nodes = nodes
    ontologyData.value.edges = edges
}

// ==================== P0：来源核对（不在低层删除/覆盖证据，只改变人工结论并留痕） ====================
type KnowledgeReviewKind = 'entity' | 'relation'

const findReviewTarget = (kind: KnowledgeReviewKind, id: string): any => {
    if (kind === 'entity') return findEntityByIdInGlobal(id)
    for (const relation of globalRelations.value.values()) if (relation.id === id) return relation
    return null
}

const syncKnowledgeViewsAfterReview = () => {
    updateOntologyViewer()
    updateEntityCards()
    if (selectedEntityForCards.value && showEntityCardDetail.value) {
        const fresh = globalEntities.value.get(selectedEntityForCards.value.name.toLowerCase())
        if (fresh) selectedEntityForCards.value = fresh
    }
}

const reviewKnowledgeItem = (
    kind: KnowledgeReviewKind,
    id: string,
    nextVerification: KbEvidenceVerification,
    note = '',
): boolean => {
    const target = findReviewTarget(kind, id)
    if (!target) return false
    Object.assign(target, knowledgeMetaOf(target))
    if (nextVerification === 'verified' && !canVerifyKbItem(target, blocks.value)) {
        kb_state.value = store.locales === 'zh'
            ? '原摘录已失效、来源缺失或没有可核验摘录，不能标记为已核对；请先补查依据或编辑。'
            : 'The excerpt is invalid, source is missing or there is no verifiable evidence; cannot mark as verified.'
        ElMessage.warning(kb_state.value)
        return false
    }
    const before = target.verification
    const now = Date.now()
    target.verification = nextVerification
    target.updatedAt = now
    if (nextVerification === 'unverified') {
        delete target.reviewedAt
        delete target.reviewNote
    } else {
        target.reviewedAt = now
        target.reviewNote = String(note || '').slice(0, 500)
    }
    appendKnowledgeHistory(target, {
        at: now, actor: 'user', action: nextVerification === 'verified' ? 'verified' : nextVerification === 'disputed' ? 'disputed' : 'reset-unverified',
        from: before, to: nextVerification, ...(note ? { note } : {}),
    })
    syncKnowledgeViewsAfterReview()
    kb_state.value = store.locales === 'zh'
        ? `已更新核对状态：${kbTrustLabel(nextVerification, true)}`
        : `Verification updated: ${kbTrustLabel(nextVerification, false)}`
    return true
}

/** 旧数据补查：仅用已有切片中实体名附近的真实原文，结果仍是未核对。 */
const backfillEntityEvidence = (entityId: string): boolean => {
    const entity = findEntityByIdInGlobal(entityId)
    if (!entity) return false
    Object.assign(entity, knowledgeMetaOf(entity))
    if ((entity.evidence || []).length > 0) {
        kb_state.value = store.locales === 'zh' ? '该实体已有证据引用，不重复追加' : 'This entity already has evidence references'
        return false
    }
    let related = (entity.associatedBlocks || []).map((id: string) => blocks.value.find((b: any) => b.id === id)).filter(Boolean)
    if (!related.length && (entity.associatedFiles || []).length) {
        // 旧数据或切片重新编号后，按实体记录的文件回查当前切片。
        const files = new Set((entity.associatedFiles || []).map((path: string) => kbFileKey(path)))
        related = blocks.value.filter((b: any) => files.has(kbFileKey(String(b.filePath || ''))))
    }
    const refs = buildKbEvidenceRefsFromBlocks(related, entity.name, { idPrefix: 'ev-backfill' })
    if (!refs.length) {
        kb_state.value = store.locales === 'zh' ? '关联切片没有可用的原文片段' : 'No usable excerpts in associated blocks'
        return false
    }
    const now = Date.now()
    entity.evidence = refs
    entity.createdAt = entity.createdAt || now
    entity.updatedAt = now
    appendKnowledgeHistory(entity, { at: now, actor: 'import', action: 'evidence-backfilled', note: `从 ${refs.length} 个关联切片补查原文片段；未自动确认` })
    syncKnowledgeViewsAfterReview()
    kb_state.value = store.locales === 'zh' ? `已补查 ${refs.length} 条原文片段，仍需人工核对` : `Backfilled ${refs.length} excerpts; still unverified`
    return true
}

const reviewEntities = computed(() => Array.from(globalEntities.value.values()))
const reviewRelations = computed(() => Array.from(globalRelations.value.values()))
const pendingReviewCount = computed(() => {
    let pending = 0
    for (const item of reviewEntities.value) if (kbTrustStatus(item, blocks.value).status !== 'verified') pending++
    for (const item of reviewRelations.value) if (kbTrustStatus(item, blocks.value).status !== 'verified') pending++
    return pending
})

// ==================== 知识类型 Schema：实体规范化、候选与覆盖率 ====================
const getKnowledgeSchema = (): KbKnowledgeSchema => {
    let schema = model.value.knowledgeSchema
    if (!schema || schema.version !== 1 || !Array.isArray(schema.types) || !schema.types.length) {
        schema = normalizeKnowledgeSchema(schema, String(model.value.ontologyEntityTypes || LEGACY_ENTITY_TYPES_SEED))
        model.value.knowledgeSchema = schema
    }
    return schema
}

/** 候选列表完全由当前实体推导（保留首次发现时间与示例），不靠抽取时累加计数造成漂移。 */
const refreshKnowledgeSchemaCandidates = (schema: KbKnowledgeSchema) => {
    const next = withKbCandidatesFromEntities(schema, reviewEntities.value, Date.now())
    if (JSON.stringify(next.candidates) !== JSON.stringify(schema.candidates)) {
        schema.candidates = next.candidates
        schema.updatedAt = Date.now()
    }
}

const schemaContextForEntity = (entity: any) => ({
    filePaths: Array.isArray(entity?.associatedFiles) ? entity.associatedFiles : [],
})

/** 把实体当前/原始 type 重新按 schema 解析；未知或越出目录/来源的类型只进入候选。 */
const reconcileEntityTypesWithSchema = (): boolean => {
    const schema = getKnowledgeSchema()
    let changed = false
    const now = Date.now()
    for (const entity of globalEntities.value.values()) {
        const raw = String((entity as any).typeCandidate || entity.type || '').trim()
        if (!raw) continue
        const res = resolveKbEntityType(raw, schema, schemaContextForEntity(entity))
        const before = `${entity.type || ''}\u0000${(entity as any).typeCandidate || ''}\u0000${(entity as any).typeResolution || ''}`
        const isCandidate = res.status === 'candidate' || res.status === 'out-of-scope'
        const nextType = isCandidate ? res.type : res.type
        const nextCandidate = isCandidate ? String(res.candidate || res.raw || raw) : ''
        const nextStatus = res.status
        if ((entity.type || '') !== nextType) entity.type = nextType
        if (nextCandidate) (entity as any).typeCandidate = nextCandidate
        else delete (entity as any).typeCandidate
        ;(entity as any).typeResolution = nextStatus
        const after = `${entity.type || ''}\u0000${(entity as any).typeCandidate || ''}\u0000${(entity as any).typeResolution || ''}`
        if (before !== after) {
            appendKnowledgeHistory(entity, {
                at: now, actor: 'import', action: 'schema-type-resolved',
                note: isCandidate
                    ? `类型「${nextCandidate}」${res.status === 'out-of-scope' ? '不适用于当前目录/来源' : '尚未在 schema 中声明'}，作为候选保留，暂归入「${entity.type}」`
                    : `类型解析为「${entity.type}」（${res.status === 'alias' ? '别名规范化' : '已声明'}）`,
            })
            ;(entity as any).updatedAt = now
            changed = true
        }
    }
    refreshKnowledgeSchemaCandidates(schema)
    if (changed) {
        updateOntologyViewer()
        updateEntityCards()
        if (selectedEntityForCards.value && showEntityCardDetail.value) {
            const fresh = globalEntities.value.get(selectedEntityForCards.value.name.toLowerCase())
            if (fresh) selectedEntityForCards.value = fresh
        }
    }
    return changed
}

// 设置页编辑名称/别名/来源范围、批准候选后，自动重解析已有实体并刷新候选与覆盖率。
watch(
    () => {
        const s = getKnowledgeSchema()
        return JSON.stringify({
            defaultType: s.defaultType,
            types: s.types.map((t) => [t.id, t.name, t.aliases, t.scope]),
            ignoredTypes: s.ignoredTypes,
        })
    },
    () => { reconcileEntityTypesWithSchema() },
)

/** 清空本体/实体的实际动作（无确认框）：供 resetKbState 等内部状态重置复用，内部流程不应弹确认 */
const doClearOntology = () => {
    // 清空构建进度（含断点 savedOntologyState）：清空后应从「开始」重新抽取，而非显示「继续」
    clearBuildProgress()
    // 社区报告正在生成/暂停时一并终止：报告与社区都要清掉，循环不应继续写入
    if (reportProgress.value.isRunning || reportProgress.value.isPaused) stopCommunityReports()
    // 若仍有正在运行/展示的「构建本体」步骤，先收尾，避免状态栏残留“构建本体 第 x/y 批”或误判为“完成”
    if (ontologyStepIdx != null) {
        setPrepStep(ontologyStepIdx, 'error', store.locales === 'zh' ? '已清空本体' : 'Ontology cleared')
        ontologyStepIdx = null
    }
    globalEntities.value.clear()
    globalRelations.value.clear()
    entityToBlocksIndex.value.clear()
    ontologyData.value.nodes = []
    ontologyData.value.edges = []
    entityCards.value = []
    filteredEntityCards.value = []
    communityResult.value = null
    communityReports.value = []
    ontologyNodePosCache.clear()
    clearEntityVectorCache() // 实体变更后清空共享向量缓存，避免陈旧向量
    kb_state.value = store.locales === 'zh' ? '本体已清空' : 'Ontology cleared'
}

/** 清空本体/实体：危险操作，二次确认，避免误触清空全部实体/关系/卡片/社区 */
const clearOntology = async () => {
    try {
        await ElMessageBox.confirm(
            store.locales === 'zh'
        ? '确定要清空本体/实体吗？将删除全部实体（即实体条目）及其实体间的关系，并清除由此派生的社区与报告；切片内容不受影响。此操作无法撤销。'
                : 'Clear the ontology/entities? This removes all entities (the entities cards), their relations, and the derived communities/reports. Slice content is unaffected. This cannot be undone.',
            store.locales === 'zh' ? '清空本体' : 'Clear Ontology',
            {
                type: 'warning',
                confirmButtonText: store.locales === 'zh' ? '清空' : 'Clear',
                cancelButtonText: store.locales === 'zh' ? '取消' : 'Cancel',
                closeOnClickModal: false,
            },
        )
    } catch { return }
    doClearOntology()
}

/** 重置知识库所有状态（与初始化进入模块一致：清除切片/文件摘要/本体/社区/报告/测试用例等） */
const resetKbState = () => {
    blocks.value = []
    kbVectorStoreBacked.value = false
    kbVectorStoreCount.value = 0
    files.value = []
    documents.value = [{ name: '全部' }]
    documentName.value = '全部'
    previewContent.value = ''
    result.value = ''
    currentEvidence.value = []
    testCases.value = { questions: [], answers: [], source: 'bank' }
    testData.value = null
    fileSummaries.value.clear()
    fileIndex.value.clear()
    buildManifest.value = {}
    fileChanges.value = { added: [], modified: [], deleted: [] }
    fileRegistry.value = {}
  fileJobs.value = []
  conversionReview.value = null
  pendingConversionReviews.value = []
    // 内部重置（非用户点「清空本体」）：直接清，不弹确认框
    doClearOntology()
    clearExtractProgress()
    clearBuildProgress()
    resetScrollLoad()
    isKbLoaded.value = false
}

// 社区检测
const detectCommunities = () => {
    if (globalEntities.value.size === 0) {
        kb_state.value = store.locales === 'zh' ? '没有实体数据，请先构建本体' : 'No entity data, please build ontology first'
        return
    }
    if (globalRelations.value.size === 0) {
        kb_state.value = store.locales === 'zh' ? '没有关系数据，社区检测需要实体间的关系' : 'No relationship data, community detection requires relations'
        return
    }

    const entities = Array.from(globalEntities.value.values())
    const relations = Array.from(globalRelations.value.values())
    
    kb_state.value = store.locales === 'zh' ?
        `运行社区检测: ${entities.length}实体, ${relations.length}关系...` :
        `Running community detection: ${entities.length} entities, ${relations.length} relations...`

    const result = detectCommunitiesFromOntology(entities, relations, {
        resolution: 1.0,
        defaultWeight: 1,
    })

    communityResult.value = result

    // 更新本体视图以显示社区信息
    updateOntologyViewer()

    // 输出统计
    const communityList = Array.from(result.communities.entries())
        .sort(([, a], [, b]) => b.length - a.length)
    
    let stats = store.locales === 'zh' ?
        `社区检测完成: ${result.count}个社区, 模块度:${result.modularity.toFixed(3)}` :
        `Community detection done: ${result.count} communities, modularity:${result.modularity.toFixed(3)}`
    
    if (communityList.length > 0) {
        const top5 = communityList.slice(0, 5)
        stats += store.locales === 'zh' ?
            `，最大社区: ${top5.map(([id, nodes]) => `${nodes.length}个实体`).join(', ')}` :
            `, largest: ${top5.map(([id, nodes]) => `${nodes.length} entities`).join(', ')}`
    }
    
    kb_state.value = stats
    console.log('社区检测结果:', result)
}

const continueBuildOntology = async () => {
    if (buildProgress.value.isPaused) {
        buildProgress.value.isPaused = false
        buildProgress.value.isRunning = true
        saveBuildProgress()
        
        if (buildProgress.value.savedOntologyState) {
            kb_state.value = store.locales === 'zh' ? 
                `恢复本体状态: ${buildProgress.value.savedOntologyState.entities.length}个实体节点, ${buildProgress.value.savedOntologyState.relations.length}个关系` : 
                `Restoring ontology state: ${buildProgress.value.savedOntologyState.entities.length} entity nodes, ${buildProgress.value.savedOntologyState.relations.length} relations`
        }
        // 底部状态栏：恢复时若没有「构建本体」步骤（如刷新后恢复）则补一个
        if (ontologyStepIdx == null) ontologyStepIdx = prepPushStep(store.locales === 'zh' ? '构建本体' : 'Build Ontology')
        setPrepStep(ontologyStepIdx, 'running', store.locales === 'zh' ? '继续构建...' : 'Resuming...')
        await buildOntologyFromKnowledgeBase((detail) => { if (ontologyStepIdx != null) setPrepStep(ontologyStepIdx, 'running', detail) })
        if (ontologyStepIdx != null && !buildProgress.value.isPaused) setPrepStep(ontologyStepIdx, 'done', store.locales === 'zh' ? '本体构建完成' : 'Ontology built')
    } else if (loadBuildProgress()) {
        kb_state.value = store.locales === 'zh' ? 
            `从保存的进度恢复本体构建: ${buildProgressText.value}` : 
            `Resuming ontology building from saved progress: ${buildProgressText.value}`
        if (ontologyStepIdx == null) ontologyStepIdx = prepPushStep(store.locales === 'zh' ? '构建本体' : 'Build Ontology')
        setPrepStep(ontologyStepIdx, 'running', store.locales === 'zh' ? '从保存进度恢复...' : 'Resuming from saved progress...')
        await buildOntologyFromKnowledgeBase((detail) => { if (ontologyStepIdx != null) setPrepStep(ontologyStepIdx, 'running', detail) })
        if (ontologyStepIdx != null && !buildProgress.value.isPaused) setPrepStep(ontologyStepIdx, 'done', store.locales === 'zh' ? '本体构建完成' : 'Ontology built')
    } else {
        kb_state.value = store.locales === 'zh' ? '没有可恢复的本体构建进度，请重新开始' : 'No ontology building progress to resume'
    }
}

const startBuildOntology = async (onProgress?: (detail: string) => void) => {
    if (buildProgress.value.isRunning) {
        kb_state.value = store.locales === 'zh' ? '本体构建已在运行中' : 'Ontology building already running'
        return
    }
    clearBuildProgress()
    buildProgress.value.startTime = Date.now()
    // 底部状态栏：手动/按钮触发时向 prep-status-panel 推送「构建本体」步骤（自动构建 ensureOntology 已自行管理步骤，避免重复）
    const hasBlocks = blocks.value.length > 0
    const stepIdx = onProgress ? null : prepPushStep(store.locales === 'zh' ? '构建本体' : 'Build Ontology')
    ontologyStepIdx = stepIdx
    const cb = stepIdx != null
        ? (detail: string) => setPrepStep(stepIdx, 'running', detail)
        : onProgress
    try {
        await buildOntologyFromKnowledgeBase(cb)
        // 正常完成（若中途被停止，stopBuildOntology 已把 ontologyStepIdx 置空并标记「已停止」）
        if (stepIdx != null && ontologyStepIdx === stepIdx) {
            if (!hasBlocks) setPrepStep(stepIdx, 'error', store.locales === 'zh' ? '没有切片数据，请先处理文件' : 'No slice data, process files first')
            else setPrepStep(stepIdx, 'done', store.locales === 'zh' ? '本体构建完成' : 'Ontology built')
        }
    } catch (e) {
        console.error('本体构建失败:', e)
        if (stepIdx != null) setPrepStep(stepIdx, 'error', store.locales === 'zh' ? '本体构建失败' : 'Ontology build failed')
    } finally {
        ontologyStepIdx = null
    }
}

// ===== 社区报告生成（GraphRAG 风格；支持暂停 / 断点续跑） =====
const generateCommunityReportsAction = async (onProgress?: (detail: string) => void, opts: { resume?: boolean } = {}) => {
    // 已有运行中/暂停中的循环时不再起新循环（避免并发写报告）
    if (reportProgress.value.isRunning || reportProgress.value.isPaused) {
        kb_state.value = store.locales === 'zh'
            ? '社区报告生成已在运行或暂停中，请先继续或停止'
            : 'Community report generation is already running/paused — resume or stop it first'
        return
    }
    if (!communityResult.value || communityResult.value.count === 0) {
        kb_state.value = store.locales === 'zh' ? '请先运行社区检测' : 'Please run community detection first'
        return
    }
    if (blocks.value.length === 0) {
        kb_state.value = store.locales === 'zh' ? '没有切片数据' : 'No block data'
        return
    }

    const reportIdx = prepPushStep(store.locales === 'zh' ? '社区报告' : 'Community Reports')
    reportStepIdx = reportIdx
    const comMap = communityResult.value.communities
    const totalComs = comMap.size
    let completed = 0
    let generatedOk = 0
    let failedCount = 0
    let reusedCount = 0
    const reports: CommunityReport[] = []

    // 断点续跑：装载已完成报告（签名 → 报告），同社区直接复用；全新生成则丢弃旧断点
    if (!reportResumeReports) reportResumeReports = new Map()
    if (!opts.resume) {
        reportResumeReports = new Map()
        localStorage.removeItem('communityReportProgress')
    }
    reportProgress.value.isRunning = true
    reportProgress.value.isPaused = false
    reportProgress.value.totalCommunities = totalComs
    reportProgress.value.doneCommunities = 0
    reportProgress.value.startTime = Date.now()
    saveReportProgress()

    // 构建实体 ID → 实体名称（小写）的映射，entityToBlocksIndex 的 key 是实体名称
    const idToNameMap = new Map<string, string>()
    for (const [nameKey, entity] of globalEntities.value.entries()) {
        idToNameMap.set(entity.id, nameKey)
    }

    for (const [comId, entityIds] of comMap.entries()) {
        // 暂停：停在社区边界，等用户点「继续」（断点已保存）
        while (reportProgress.value.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 100))
            if (!reportProgress.value.isRunning) return
        }
        // 停止 / 清空本体：立即退出，避免继续写入已清空的报告
        if (!reportProgress.value.isRunning) return

        completed++
        setPrepStep(reportIdx, 'running', `(${completed}/${totalComs})`)
        const reportMsg = store.locales === 'zh' ?
            `正在生成社区报告 (${completed}/${totalComs})...` :
            `Generating community report (${completed}/${totalComs})...`
        kb_state.value = reportMsg
        onProgress?.(reportMsg)

        // 通过 ID→名称映射获取该社区的实体名称列表（小写）
        const entityNameKeys = entityIds
            .map(eid => idToNameMap.get(eid))
            .filter(Boolean) as string[]

        // 收集实体显示名
        const entityNames = entityNameKeys
            .map(key => globalEntities.value.get(key)?.name)
            .filter(Boolean) as string[]

        const communityName = entityNames[0] || `社区${comId}`
        const signature = communitySignature(entityIds)

        // 断点续跑：该社区已有生成好的报告（按稳定签名匹配）→ 直接复用，跳过推理
        const reused = opts.resume ? reportResumeReports.get(signature) : undefined
        if (reused && reused.summary) {
            reports.push({ ...reused, communityId: comId, signature, members: [...entityIds] })
            reusedCount++
            communityReports.value = [...reports]
            reportProgress.value.doneCommunities = completed
            saveReportProgress()
            continue
        }

        // 收集关联文本（传入实体名称，与 entityToBlocksIndex 的 key 匹配）
        const contextText = collectCommunityContext(
            entityNameKeys,
            entityToBlocksIndex.value,
            blocks.value
        )

        if (!contextText) {
            console.warn(`社区 ${comId} 跳过: 无关联切片 (实体数=${entityIds.length}, 映射到名称=${entityNameKeys.length})`)
            // 占位报告，保持报告列表完整（供后续增量按签名复用）
            reports.push({ communityId: comId, title: communityName, summary: '', findings: [], rating: 0, signature, members: [...entityIds] })
            communityReports.value = [...reports]
            reportProgress.value.doneCommunities = completed
            saveReportProgress()
            continue
        }

        const prompt = buildCommunityReportPrompt({
            communityName,
            entityNames,
            contextText,
            language: store.locales
        })

        // 自动重试：最多 2 次（LLM 输出偶发 JSON 解析失败）
        let ok = false
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            if (attempt > 0) {
                setPrepStep(reportIdx, 'running', `(${completed}/${totalComs}) 重试 ${attempt}`)
                kb_state.value = store.locales === 'zh' ? `社区 ${comId} 生成失败，正在重试...` : `Community ${comId} failed, retrying...`
            }
            try {
                const response = await kbChat([{ role: 'user', content: prompt }])
                const parsed = safeParseLlmJson(response)
                if (!parsed) throw new Error('无法解析社区报告 JSON')
                const newReport: CommunityReport = {
                    communityId: comId,
                    title: parsed.title || communityName,
                    summary: parsed.summary || '',
                    findings: parsed.findings || [],
                    rating: parsed.rating ?? 5,
                    signature,
                    members: [...entityIds],
                }
                reports.push(newReport)
                // 记入断点：暂停 / 界面重载后按签名复用，不再重复推理
                reportResumeReports.set(signature, newReport)
                generatedOk++
                ok = true
            } catch (e) {
                if (attempt === 1) {
                    console.error(`社区 ${comId} 报告生成失败:`, e)
                    failedCount++
                    // 占位报告，避免该社区缺失
                    reports.push({ communityId: comId, title: communityName, summary: '', findings: [], rating: 0, signature, members: [...entityIds] })
                }
            }
        }
        // 每生成一个报告就更新 communityReports（UI 实时刷新）并保存断点（暂停 / 重启后可续跑）
        communityReports.value = [...reports]
        reportProgress.value.doneCommunities = completed
        saveReportProgress()
    }

    // 全部完成：清空断点，按钮回到「生成报告」
    const reusedText = reusedCount ? (store.locales === 'zh' ? ` / 复用 ${reusedCount}` : ` / reused ${reusedCount}`) : ''
    reportProgress.value.isRunning = false
    reportProgress.value.isPaused = false
    if (reportStepIdx != null) {
        setPrepStep(reportStepIdx, 'done', store.locales === 'zh'
            ? `生成 ${generatedOk} / 失败 ${failedCount}${reusedText}（共 ${totalComs}）`
            : `ok ${generatedOk} / fail ${failedCount}${reusedText} (of ${totalComs})`)
        reportStepIdx = null
    }
    clearReportProgress()
    kb_state.value = store.locales === 'zh' ?
        `社区报告生成完成！成功 ${generatedOk} / 失败 ${failedCount}${reusedText} / 共 ${totalComs} 份` :
        `Community reports generated! ok ${generatedOk} / fail ${failedCount}${reusedText} / of ${totalComs}`

    console.log('社区报告:', reports)
}

// ===== 策略统一入口（前置条件 + 分派） =====

/** 对单个社区重新推理（重新生成该社区的报告，保留其它社区报告） */
const reReasonCommunity = async (comId: number | null) => {
    if (comId === null) return
    if (!communityResult.value || communityResult.value.count === 0) return
    const entityIds = communityResult.value.communities.get(comId)
    if (!entityIds || entityIds.length === 0) {
        kb_state.value = store.locales === 'zh' ? `未找到社区 #${comId}` : `Community #${comId} not found`
        return
    }
    const reportIdx = prepPushStep(store.locales === 'zh' ? `社区 #${comId} 重新推理` : `Community #${comId} re-reason`)
    setPrepStep(reportIdx, 'running', store.locales === 'zh' ? '正在生成报告...' : 'Generating report...')

    // 实体 ID → 实体名称（小写）映射，与 entityToBlocksIndex 的 key 匹配
    const idToNameMap = new Map<string, string>()
    for (const [nameKey, entity] of globalEntities.value.entries()) {
        idToNameMap.set(entity.id, nameKey)
    }
    const entityNameKeys = entityIds.map(eid => idToNameMap.get(eid)).filter(Boolean) as string[]
    const entityNames = entityNameKeys.map(key => globalEntities.value.get(key)?.name).filter(Boolean) as string[]
    const contextText = collectCommunityContext(entityNameKeys, entityToBlocksIndex.value, blocks.value)
    const communityName = entityNames[0] || `社区${comId}`
    const signature = communitySignature(entityIds)

    if (!contextText) {
        setPrepStep(reportIdx, 'error', store.locales === 'zh' ? '无关联切片' : 'No linked blocks')
        kb_state.value = store.locales === 'zh' ? `社区 #${comId} 无关联切片，无法推理` : `Community #${comId} has no linked blocks`
        return
    }

    const prompt = buildCommunityReportPrompt({ communityName, entityNames, contextText, language: store.locales })
    // 自动重试：最多 2 次
    let ok = false
    let newReport: CommunityReport | null = null
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) setPrepStep(reportIdx, 'running', store.locales === 'zh' ? '重试...' : 'Retrying...')
        try {
            const response = await kbChat([{ role: 'user', content: prompt }])
            const parsed = safeParseLlmJson(response)
            if (!parsed) throw new Error('无法解析社区报告 JSON')
            newReport = {
                communityId: comId,
                title: parsed.title || communityName,
                summary: parsed.summary || '',
                findings: parsed.findings || [],
                rating: parsed.rating ?? 5,
                signature,
                members: [...entityIds],
            }
            ok = true
        } catch (e) {
            if (attempt === 1) {
                console.error(`社区 ${comId} 重新推理失败:`, e)
                setPrepStep(reportIdx, 'error', store.locales === 'zh' ? '生成失败' : 'Failed')
                kb_state.value = store.locales === 'zh' ? `社区 #${comId} 重新推理失败` : `Community #${comId} re-reason failed`
                return
            }
        }
    }
    if (newReport) {
        // 替换该社区的报告，保留其它社区
        communityReports.value = [...communityReports.value.filter(r => r.communityId !== comId), newReport]
        setPrepStep(reportIdx, 'done', store.locales === 'zh' ? '重新推理完成' : 'Done')
        kb_state.value = store.locales === 'zh' ? `社区 #${comId} 重新推理完成` : `Community #${comId} re-reasoned`
    }
}

/** 确保本体就绪（自动构建），失败返回 false */
const ensureOntology = async (): Promise<boolean> => {
    if (globalEntities.value.size > 0) return true
    const buildIdx = prepPushStep(store.locales === 'zh' ? '构建本体' : 'Build Ontology')
    _suppressKbMsg = true
    try {
        await startBuildOntology((detail) => setPrepStep(buildIdx, 'running', detail))
    } finally {
        _suppressKbMsg = false
    }
    if (globalEntities.value.size === 0) {
        setPrepStep(buildIdx, 'error', store.locales === 'zh' ? '本体构建失败' : 'Ontology build failed')
        return false
    }
    setPrepStep(buildIdx, 'done', store.locales === 'zh' ? '本体构建完成' : 'Ontology built')
    return true
}

/** 确保社区报告就绪（本体 → 社区检测 → 报告），失败返回 false */
const ensureCommunityReports = async (): Promise<boolean> => {
    if (communityReports.value.length > 0) return true
    if (!communityResult.value || communityResult.value.count === 0) {
        if (!(await ensureOntology())) return false
        detectCommunities()
        if (!communityResult.value || communityResult.value.count === 0) return false
    }
    _suppressKbMsg = true
    try {
        await generateCommunityReportsAction(() => {})
    } finally {
        _suppressKbMsg = false
    }
    return communityReports.value.length > 0
}

/**
 * 统一策略执行入口：按策略类型做前置准备（本体/社区）后分派到对应执行器。
 * 相似度/本体/多跳 → pipelineChat（runStrategy pipeline）
 * 社区            → communityChat（runStrategy mapreduce）
 * Agentic         → agenticChat（runStrategy agentic）
 */
const runChatStrategy = async (strategyId: string, prompt: string) => {
    if (!prompt || !prompt.trim()) return false
    if (!(await ensureKbReady())) return false
    const def = getStrategies().find(s => s.id === strategyId)
    if (!def) return false

    result.value = store.locales == 'zh' ? '正在准备检索策略...' : 'Preparing retrieval strategy...'

    // 自动执行处理管线（语义增强/文件增强）：Q_vector / fileIndex 未就绪时补跑，确保增强相似度可用
    await ensureIngestionReady(strategyId)

    // 前置条件：Agentic 按启用的工具判定；Hybrid 按启用的通道判定（entity/graph/community → 本体/社区）
    const agentTools = def.agentTools || {}
    const hybridChannels = def.channels || {}
    const needsOntology = def.kind === 'agentic'
        ? (agentTools.entity_link !== false || agentTools.graph_hop !== false)
        : def.kind === 'hybrid'
            ? (hybridChannels.entity !== false || hybridChannels.graph !== false || hybridChannels.community !== false)
            : (def.kind === 'pipeline' && def.steps.some(st => ['entity_link', 'graph_hop', 'community_select', 'boost'].includes(st.primitive)))
    if (needsOntology && !(await ensureOntology())) {
        result.value = store.locales === 'zh' ? '本体构建失败，无法使用该策略。' : 'Ontology build failed.'
        return false
    }

    const needsCommunity = def.kind === 'agentic'
        ? agentTools.community_search !== false
        : def.kind === 'hybrid'
            ? hybridChannels.community !== false
            : def.kind === 'mapreduce'
    if (needsCommunity && !(await ensureCommunityReports())) {
        result.value = store.locales === 'zh' ? '社区报告构建失败，无法使用该策略。' : 'Community reports build failed.'
        return false
    }

    // 非 Agentic 策略清空旧的推理步骤（避免右侧「推理路径」面板残留上次的 agentic 轨迹）
    if (def.kind === 'pipeline') { agentSteps.value = []; return pipelineChat(strategyId, prompt, strategyId) }
    if (def.kind === 'mapreduce') { agentSteps.value = []; return communityChat(prompt) }
    if (def.kind === 'hybrid') { agentSteps.value = []; return hybridChat(strategyId, prompt) }
    return agenticChat(prompt)
}

// ===== 社区搜索（GraphRAG Map-Reduce，经 runStrategy('community')） =====
const communityChat = async (userPrompt: string) => {
    result.value = ''
    const appendResult = (msg: string) => { result.value += msg + '\n\n' }
    appendResult(store.locales === 'zh' ? '社区搜索启动中...' : 'Community search starting...')
    let summaryStarted = false
    const run = await runKbStrategy('community', userPrompt, {
        onProgress: (msg: string) => { appendResult(msg) },
        onStream: (chunk: string) => {
            if (!summaryStarted) { summaryStarted = true; result.value += '\n---\n\n' }
            result.value += chunk
        },
    })
    if (!run) return false
    const sr = run.sr
    if (!sr.meta.mapResults?.length) {
        appendResult(store.locales === 'zh' ? '未生成中间结果' : 'No intermediate results generated')
    }
    if (!run.started() && sr.answer) {
        result.value += (sr.answer || (store.locales === 'zh' ? '未找到相关信息' : 'No relevant information found'))
    }
    currentEvidence.value = filterEvidenceTopK(sr.evidence, model.value.evidenceTopK)
    return true
}

// ===== 本体增强检索（runStrategy('ontology')） =====
const chatWithOntology = async (userPrompt: string) => {
    return runChatStrategy('ontology', userPrompt)
}

const blocksWithId = computed(() => {
  return blocks.value.map((block: any) => ({
    ...block,
    preview: block.A?.substring(0, 150) + (block.A?.length > 150 ? '...' : ''),
    fileName: block.label || block.filePath?.split('/').pop() || '未知文件'
  }))
})

const handleBlockClick = (block: any) => {
    console.log('点击切片:', block)
    const index = blocks.value.findIndex((b: any) => b.id === block.id)
    if (index !== -1) {
        const blockElements = document.querySelectorAll('.block')
        if (blockElements[index]) {
            blockElements[index].scrollIntoView({ behavior: 'smooth', block: 'center' })
            ;(blockElements[index] as HTMLElement).style.border = '2px solid #2196F3'
            setTimeout(() => {
                ;(blockElements[index] as HTMLElement).style.border = ''
            }, 2000)
        }
    }
}

// 键盘事件处理：在模态框中按Enter键提交
const handleModalKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !isAddingEntity.value) {
        event.preventDefault()
        addEntityManually()
    } else if (event.key === 'Escape') {
        closeAddEntityModal()
    }
}

onMounted(async () => {
    // 生命周期诊断（保活排查）：这三条日志能一眼看出「切模块是否把本面板销毁了」——
    // 切走时若打印「组件被卸载」，说明保活没生效，切片/问题库/测试结果会被 init 重置。
    console.log('[知识库] 首次挂载（走 init：加载工作区/扫描知识库）')
    syncViewportWidth()
    window.addEventListener('resize', syncViewportWidth)
    // 窄屏首次进入：先显示分区列表；之后记住上次分区，直接进二级页面
    if (isNarrow.value && !sectionVisited) showSectionList.value = true
    // 旧存档 mainPanel='学习'：迁移到知识库后，直接打开学习-总览
    if (store.pendingLearningOpen) {
        store.pendingLearningOpen = false
        viewMode.value = 'learn'
        learnTab.value = 'overview'
        showSectionList.value = false
    }
    // 外部打开（文件关联双击 .kb / 知识管理双击 .kb）：**优先处理**，不等 init。
    // init 内含工作区文件扫描（loadFolderFiles），工作区大或含大文件时会非常慢，
    // 排在它后面会导致「知识库模块打开了，但目标知识库很久/一直没加载」。
    // 首次挂载前 store 已收到引用回跳请求时，watch 不会补发；先收进本地待定位状态。
    if (store.kbCitationToOpen && !pendingKbCitation.value) {
        pendingKbCitation.value = store.kbCitationToOpen
        store.kbCitationToOpen = null
    }
    await nextTick()
    const loadedExternalKb = await openExternalKb()
    kbInitDone = true
    // init 失败（如模型配置异常）只记录日志，不影响已完成的文件打开；
    // 已加载外部知识库时跳过工作区加载，避免它清空刚加载的切片/问题库/文件摘要
    try {
        await init(loadedExternalKb)
    } catch (e) {
        console.warn('[knowRAG] 初始化失败:', e)
    }
    // 窗口缩放时，若可视区放大而切片不足，自动补足显示（避免空白）
    window.addEventListener('resize', onWindowResize)
    // 外部程序改动知识库文件后切回应用时，自动检测并刷新「文件」标签页徽标
    window.addEventListener('focus', onWindowFocusFileCheck)
    // 当前文件夹的实时监听（与知识树 watcher 共享根目录并集）
    await startKbFileWatcher()
})

// KeepAlive 缓存：切回本面板时恢复 Atlas 视图（首次挂载由 onMounted 走 init，这里不重复初始化）
onActivated(() => {
    console.log('[知识库] 从缓存恢复（keep-alive 生效：切片/问题/测试结果保留）')
    // 兜底：初始化已完成而仍有待打开标记（如面板在后台时收到「打开 .kb」请求）→ 补做加载
    if (store.kbCitationToOpen && !pendingKbCitation.value) {
        pendingKbCitation.value = store.kbCitationToOpen
        store.kbCitationToOpen = null
    }
    if (kbInitDone && store.kbPathToOpen) openExternalKb()
    else if (pendingKbCitation.value) nextTick(() => tryLocatePendingCitation())
    if (viewMode.value === 'atlas' && atlasModuleRef.value) {
        try { atlasModuleRef.value.refreshAtlas() } catch (e) {}
    }
    // 切回本面板时若停在「文件」标签页，检测一次文件变更
    if (viewMode.value === 'file') scheduleFileViewChangeCheck()
    void startKbFileWatcher()
})

// KeepAlive 缓存：切走本面板时清理 Atlas 释放资源（后台任务如切片/构建不受影响）
onDeactivated(() => {
    console.log('[知识库] 已切走并留在缓存（后台任务继续，切回即恢复）')
    if (atlasModuleRef.value) {
        atlasModuleRef.value.cleanupAtlas()
    }
    stopKbFileWatcher()
})

onBeforeUnmount(() => {
    // 走到这里说明本面板被销毁（保活失效）：切片/问题库/测试结果会随 init 重置
    console.warn('[知识库] 组件被卸载 → 模块状态（切片/问题库/测试结果）将被重置')
    if (atlasModuleRef.value) {
        atlasModuleRef.value.cleanupAtlas()
    }
    cleanupScrollListener()
    window.removeEventListener('resize', onWindowResize)
    window.removeEventListener('resize', syncViewportWidth)
    window.removeEventListener('focus', onWindowFocusFileCheck)
    stopKbFileWatcher()
    store.saveConfig()
})
</script>
    
<template>
    <div class="main" :class="{ tall: isTallLayout, narrow: isNarrow }">
        <!-- 模块工具栏：路径 → 知识库版本 → 状态；右侧搜索 / 主按钮 / 更多 -->
        <div class="module-toolbar">
            <div class="mt-left">
                <button
                    v-if="!isNarrow"
                    class="mt-icon-btn mt-nav-toggle"
                    :title="navCollapsed ? (zh ? '展开导航栏' : 'Show navigation') : (zh ? '收起导航栏' : 'Hide navigation')"
                    @click="navCollapsed = !navCollapsed"
                >
                    <i class="fa fa-bars"></i>
                </button>
                <template v-if="isNarrow && !showSectionList">
                    <button class="mt-icon-btn" :title="zh ? '返回分区列表' : 'Back to sections'" @click="backToSectionList">
                        <i class="fa fa-arrow-left"></i>
                    </button>
                    <span class="mt-section-title">{{ activeSectionLabel }}</span>
                </template>
                <template v-else>
                    <!-- 路径选择：列出已打开的工作区 + 「选择新文件夹…」（与 home 的工作区选择同口径） -->
                    <div class="mt-path-wrap">
                        <button
                            class="mt-path"
                            :title="store.root || (zh ? '未选择文件夹' : 'No folder')"
                            @click.stop="togglePathPicker"
                        >
                            <i class="fa fa-folder-o"></i>
                            <span>{{ rootFolderName }}</span>
                            <i class="fa fa-angle-down mt-path-caret"></i>
                        </button>
                        <div v-if="showPathPicker" class="mt-menu-backdrop" @click="showPathPicker = false"></div>
                        <div v-if="showPathPicker" class="mt-menu mt-path-menu" @click.stop>
                            <div v-if="!workspaceOptions.length" class="mt-menu-empty">
                                {{ zh ? '还没有打开过工作区' : 'No workspace opened yet' }}
                            </div>
                            <button
                                v-for="w in workspaceOptions"
                                :key="'ws-' + w.path"
                                class="mt-menu-item"
                                :class="{ active: w.path === store.root }"
                                :title="w.path"
                                @click="switchWorkspace(w.path)"
                            >
                                <i class="fa" :class="w.path === store.root ? 'fa-folder-open-o' : 'fa-folder-o'"></i>
                                <span class="mt-menu-label">{{ w.name }}</span>
                                <span v-if="w.path === store.root" class="mt-menu-tag">{{ zh ? '当前' : 'current' }}</span>
                            </button>
                            <div class="mt-menu-sep"></div>
                            <button class="mt-menu-item" @click="pickNewFolder">
                                <i class="fa fa-plus"></i>{{ zh ? '选择新文件夹…' : 'Choose a new folder…' }}
                            </button>
                        </div>
                    </div>
                    <span v-if="!isNarrow" class="mt-sep"></span>
                </template>

                <div class="mt-kb-wrap">
                    <button class="mt-kb" :title="currentKbLabel" @click.stop="showKbMenu = !showKbMenu">
                        <i class="fa fa-database"></i>
                        <span class="mt-kb-name">{{ currentKbLabel }}</span>
                        <i class="fa fa-angle-down"></i>
                        <span class="mt-dot" :class="kbHealthKind"></span>
                    </button>
                    <div v-if="showKbMenu" class="mt-menu-backdrop" @click="showKbMenu = false"></div>
                    <div v-if="showKbMenu" class="mt-menu mt-kb-menu" @click.stop>
                        <button
                            v-for="(kb, i) in knowledgeBases"
                            :key="'kb-' + i"
                            class="mt-menu-item"
                            :class="{ active: i === selectedKbIndex }"
                            @click="selectKb(i)"
                        >
                            <span class="mt-menu-label">{{ kb.label }}</span>
                            <span v-if="kb.auto" class="mt-menu-tag">{{ zh ? '自动' : 'Auto' }}</span>
                        </button>
                        <div v-if="!knowledgeBases.length" class="mt-menu-empty">{{ zh ? '还没有保存的知识库' : 'No saved knowledge base yet' }}</div>
                        <div class="mt-menu-sep"></div>
                        <button class="mt-menu-item" :disabled="!isSliced" @click="saveFromMenu">
                            <i class="fa fa-floppy-o"></i>{{ zh ? '保存为新版本' : 'Save as new version' }}
                        </button>
                    </div>
                </div>
                <span v-if="!isNarrow" class="mt-health" :class="kbHealthKind">{{ kbHealthText }}</span>
            </div>

            <div class="mt-right">
                <button
                    v-if="!isNarrow || !showSectionList"
                    class="mt-secondary mt-save-version"
                    :disabled="!canSaveCurrentVersion || prepState.active || fullPipelineRunning"                    :title="zh ? '保存当前版本：直接覆盖当前 .kb；自动知识库会先让你输入名称（含向量库自动写入）' : 'Save current version: overwrite the current .kb; the auto KB will ask for a name first (vector DB is written automatically)'"
                    @click="saveCurrentVersion"
                >
                    <i class="fa fa-save"></i><span>{{ zh ? '保存' : 'Save' }}</span>
                </button>
                <div class="mt-config-btns">
                    <button class="mt-config-btn" :class="{ active: viewMode === 'set' && configGroup === 'knowledgebase' }" :title="zh ? '版本与共享' : 'Versions & sharing'" @click="openConfig('knowledgebase')">
                        <i class="fa fa-database"></i><span>{{ zh ? '版本与共享' : 'Versions & sharing' }}</span>
                    </button>
                    <button class="mt-config-btn" :class="{ active: viewMode === 'set' && configGroup === 'strategy' }" :title="zh ? '策略' : 'Strategies'" @click="openConfig('strategy')">
                        <i class="fa fa-cubes"></i><span>{{ zh ? '策略' : 'Strategies' }}</span>
                    </button>
                    <button class="mt-config-btn" :class="{ active: viewMode === 'set' && configGroup === 'process' }" :title="zh ? '设置' : 'Settings'" @click="openConfig('process')">
                        <i class="fa fa-cogs"></i><span>{{ zh ? '设置' : 'Settings' }}</span>
                    </button>
                </div>
            </div>
        </div>

        <div class="module-body">
            <ModuleNav v-if="!isNarrow && !navCollapsed" :groups="navGroups" :active="activeSection" @select="selectSection" />
            <SectionListPage v-if="isNarrow && showSectionList" :groups="navGroups" :active="activeSection" :zh="zh" @select="selectSection" />
            <div v-show="!isNarrow || !showSectionList" class="module-content">

        <!-- ====== 问答视图 ====== -->
        <div v-if="viewMode=='qa'" class="qa-view">
            <!-- 左侧：问答主区域 -->
            <div class="qa-main">
                <!-- 输出区：空闲时图谱占满；开始问答后图谱移到右侧，左侧显示回答 -->
                <div class="qa-stage" :class="{ 'qa-side': qaAsked }">
                    <div class="qa-answer-col">
                        <KbGraphPreview
                            v-if="!qaAsked"
                            key="graph"
                            :files="files"
                            :blocks="blocks"
                            :questions="questionBank"
                            :entities="graphEntities"
                            :relations="graphRelations"
                            :is-sliced="isSliced"
                            :is-embedded="isEmbedded"
                            :embedded-count="embeddedCount"
                            :zh="zh"
                            :compact="false"
                            :orientation="'horizontal'"
                            :scores="qaNodeScores"
                            :selected-id="qaSelectedNodeId"
                            @select="onQaGraphSelect"
                        />
                        <div v-else class="scoll qa-result-scroll">
                            <block_md :content="result" :fontSize="'12px'"/>
                            <div v-if="!qaGenerating" class="qa-result-actions">
                                <button class="qa-wiki-sediment-btn" type="button" @click="saveQaAnswerAsWiki">
                                    <i class="fa fa-book"></i>{{ zh ? '沉淀为 Wiki 页' : 'Save as Wiki page' }}
                                </button>
                            </div>
                        </div>
                    </div>
                    <div v-if="qaAsked" class="qa-graph-side">
                        <div class="qa-side-tabs">
                            <button class="qa-side-tab" :class="{ on: qaSideView === 'graph' }" @click="qaSideView = 'graph'">
                                <i class="fa fa-sitemap"></i> {{ zh ? '图谱' : 'Graph' }}
                            </button>
                            <button v-if="qaEvidenceList.length" class="qa-side-tab" :class="{ on: qaSideView === 'evidence' }" @click="qaSideView = 'evidence'">
                                <i class="fa fa-list"></i> {{ zh ? '原文列表' : 'Sources' }}
                                <span class="qa-side-badge">{{ qaEvidenceList.length }}</span>
                            </button>
                            <button v-if="qaEntityList.length" class="qa-side-tab" :class="{ on: qaSideView === 'entities' }" @click="qaSideView = 'entities'">
                                <i class="fa fa-eercast"></i> {{ zh ? '实体列表' : 'Entities' }}
                                <span class="qa-side-badge">{{ qaEntityList.length }}</span>
                            </button>
                            <button v-if="qaQuestionList.length" class="qa-side-tab" :class="{ on: qaSideView === 'questions' }" @click="qaSideView = 'questions'">
                                <i class="fa fa-question-circle-o"></i> {{ zh ? '问题列表' : 'Questions' }}
                                <span class="qa-side-badge">{{ qaQuestionList.length }}</span>
                            </button>
                            <button v-if="agentSteps.length" class="qa-side-tab qa-side-tab-mini" :class="{ on: qaSideView === 'steps' }" @click="qaSideView = 'steps'" :title="zh ? '推理路径' : 'Reasoning'">
                                <i class="fa fa-random"></i>
                            </button>
                        </div>
                        <template v-if="qaSideView === 'graph'">
                            <KbGraphPreview
                                :files="files"
                                :blocks="blocks"
                                :questions="questionBank"
                                :entities="graphEntities"
                                :relations="graphRelations"
                                :is-sliced="isSliced"
                                :is-embedded="isEmbedded"
                                :embedded-count="embeddedCount"
                                :zh="zh"
                                :compact="true"
                                :hide-head="true"
                                :orientation="isNarrow ? 'horizontal' : 'vertical'"
                                :highlight-ids="qaRelevantIds"
                                :scores="qaNodeScores"
                                :dim-others="qaRelevantIds.length > 0"
                                :selected-id="qaSelectedNodeId"
                                @select="onQaGraphSelect"
                            />
                            <div v-if="qaNodeDesc" class="qa-node-desc scoll">
                                <block_md :content="qaNodeDesc" :fontSize="'11px'"/>
                            </div>
                        </template>

                        <!-- 原文 / 实体 / 问题 / 推理列表：与图谱同一个面板，按钮切换 -->
                        <div v-else class="qa-side-list scoll">
                            <template v-if="qaSideView === 'evidence'">
                                <div v-for="(ev, idx) in qaEvidenceList" :key="ev.id" class="evidence-item evidence-clickable" :title="zh ? '点击定位到原切片' : 'Click to locate the source slice'" @click="ev.id && viewBlockContent({ id: ev.id })">
                                    <div class="evidence-item-head">
                                        <span class="evidence-idx">{{ idx + 1 }}</span>
                                        <span class="evidence-label" :title="ev.filePath">{{ ev.label }}</span>
                                        <span class="evidence-method">{{ getEvidenceMethodLabel(ev.method) }}</span>
                                        <span class="evidence-score" v-if="ev.score > 0 && evidenceMaxScore > 0">{{ ((ev.score / evidenceMaxScore) * 100).toFixed(1) }}%</span>
                                        <span class="evidence-locate"><i class="fa fa-crosshairs"></i> {{ zh ? '定位原文' : 'Locate' }}</span>
                                    </div>
                                    <div class="evidence-content">
                                        <block_md :content="ev.content" :fontSize="'10px'"/>
                                    </div>
                                    <div class="evidence-reason" v-if="ev.reason">{{ ev.reason }}</div>
                                </div>
                            </template>
                            <template v-else-if="qaSideView === 'entities'">
                                <div v-for="ent in qaEntityList" :key="ent.id || ent.name" class="qa-list-item" @click="onQaGraphSelect({ node: { kind: 'entity', id: `entity:${ent.id || ent.name}` }, item: ent })">
                                    <div class="qa-list-item-head">
                                        <i class="fa fa-eercast"></i>
                                        <b>{{ ent.name || ent.id }}</b>
                                        <span class="qa-list-item-tag">{{ ent.type || ent.layer || (zh ? '实体' : 'Entity') }}</span>
                                        <span v-if="qaNodeScores[`entity:${ent.id || ent.name}`]" class="qa-list-item-score">{{ Math.round((qaNodeScores[`entity:${ent.id || ent.name}`] / (evidenceMaxScore || 1)) * 100) }}%</span>
                                    </div>
                                    <div class="qa-list-item-meta">{{ (ent.associatedBlocks || []).length }} {{ zh ? '关联切片' : 'blocks' }}</div>
                                    <div v-if="ent.description" class="qa-list-item-desc">{{ ent.description }}</div>
                                </div>
                            </template>
                            <template v-else-if="qaSideView === 'questions'">
                                <div v-for="q in qaQuestionList" :key="q.id" class="qa-list-item" @click="onQaGraphSelect({ node: { kind: 'question', id: `question:${q.id}` }, item: q })">
                                    <div class="qa-list-item-head">
                                        <i class="fa fa-question-circle-o"></i>
                                        <b>{{ q.text || q.question }}</b>
                                    </div>
                                    <div class="qa-list-item-meta">{{ q.id }}</div>
                                </div>
                            </template>
                            <template v-else>
                                <div v-for="(st, i) in agentSteps" :key="i" class="qa-agent-step" :class="st.status">
                                    <div class="qa-agent-step-head">
                                        <span class="qa-agent-step-round">{{ st.kind === 'prefetch' ? '预' : '#' + st.round }}</span>
                                        <span class="qa-agent-step-kind" :class="st.kind || 'tool'">{{ qaAgentStepKind(st) }}</span>
                                        <span v-if="st.tool" class="qa-agent-step-tool">{{ qaAgentToolLabel(st.tool) }}</span>
                                        <span class="qa-agent-step-status" :class="st.status">
                                            <i class="fa" :class="st.status === 'running' ? 'fa-spinner fa-spin' : st.status === 'done' ? 'fa-check-circle' : 'fa-times-circle'"></i>
                                        </span>
                                    </div>
                                    <div class="qa-agent-step-result scoll">{{ st.result }}</div>
                                </div>
                            </template>
                        </div>
                    </div>
                </div>

                <!-- 输入区：复刻主页输入卡片（textarea + 左下角知识/策略 chips + 右下发送） -->
                <div class="qa-composer-wrap">
                    <div class="qa-composer">
                        <textarea
                            v-model="prompt"
                            class="qa-composer-input scoll"
                            rows="3"
                            :placeholder="store.locales=='zh' ? '请输入问题…（Enter 发送，Shift+Enter 换行）' : 'Ask a question… (Enter to send, Shift+Enter for newline)'"
                            @keydown.enter.exact.prevent="handleSearch"
                        ></textarea>

                        <div class="qa-composer-controls">
                            <select class="qa-select qa-select-mode" v-model="qaLearnMode" :title="zh ? '问答模式' : 'Answer mode'">
                                <option :value="false">{{ zh ? '普通问答' : 'Q&A' }}</option>
                                <option :value="true">{{ zh ? '学习答疑' : 'Tutor' }}</option>
                            </select>
                            <!-- 直接用 select：检索方式 / 切片策略 / 佐证数量，统一同一套样式 -->
                            <select class="qa-select" v-model="queryMethod" :title="zh ? '检索方式' : 'Retrieval method'">
                                <option v-for="opt in strategyOptions" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
                            </select>

                            <select class="qa-select" v-model="model.sliceStrategy" :title="zh ? '切片策略（自动准备 / 增量切片时生效）' : 'Slice strategy'">
                                <option value="结构">{{ zh ? '结构' : 'structure' }}</option>
                                <option value="语义">{{ zh ? '语义' : 'semantic' }}</option>
                                <option value="智能">{{ zh ? '智能' : 'smart' }}</option>
                                <option value="标识符">{{ zh ? '标识符' : 'identifier' }}</option>
                            </select>

                            <select class="qa-select qa-select-num" v-model.number="model.evidenceTopK" :title="zh ? '佐证数量（右侧面板展示上限）' : 'Evidence count'">
                                <option v-for="n in [3, 5, 8, 10, 15, 20, 30, 50]" :key="n" :value="n">{{ n }}</option>
                            </select>

                            <button
                                class="qa-send-btn"
                                :disabled="!prompt.trim()"
                                :title="zh ? '查询知识库' : 'Search knowledge base'"
                                @click="handleSearch"
                            >
                                <i class="fa fa-search"></i>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- 学习：放在 content-view 外层，切换问答/文件时 KeepAlive 仍能缓存练习状态 -->
        <KeepAlive>
            <LearningModule
                v-if="viewMode === 'learn'"
                :page="learnTab"
                :preferred-kb-path="currentKbPath"
                @navigate="(p: string) => { learnTab = p; viewMode = 'learn' }"
                @status="(s: string) => learningStatus = s"
                @counts="applyLearnCounts"
                @ask="onLearningAsk"
            />
        </KeepAlive>

        <!-- ====== 其他视图（文件/切片/本体/实体/设置；问题页已独立为常驻容器） ====== -->
        <div v-if="viewMode !== 'test' && viewMode !== 'question' && viewMode !== 'learn' && viewMode !== 'qa'" class="content-view">
            <div class="scoll" style="max-width: 100%;flex:2;height:100%;overflow-y: auto;overflow-x: hidden;">
                    <KbWikiView
                        v-if="viewMode=='wiki'"
                        :store="store"
                        :kb-key="processingStatusPath"
                        :kb-name="currentKbDisplayName"
                        :blocks="blocks"
                        :entities="wikiEntities"
                        :relations="wikiRelations"
                        :reports="wikiReports"
                        :community-members="wikiCommunityMembers"
                        :relation-types-text="model.ontologyRelationTypes"
                        :generate-text="wikiGenerateText"
                        @open-file="openWikiCitationFile"
                    />
                    <KbProcessingPanel
                        v-if="viewMode=='process'"
                        :store="store"
                        :kb-name="currentKbDisplayName"
                        :stages="processPanelStages"
                        :stats="processPanelStats"
                        :job="processPanelJob"
                        :queued-count="processPanelQueuedCount"
                        :busy="processingBusy"
                        :rebuilding="fullPipelineRunning"
                        :can-pause="processCanPause"
                        :can-resume="processCanResume"
                        :can-stop="processCanStop"
                        @refresh="refreshProcessPlan"
                        @run="runProcessKnowledge"
                        @rebuild="runProcessRebuild"
                        @rebuild-vector-db="handleRebuildVectorDb"
                        @run-stage="runProcessStage"
                        @open-view="openProcessStageView"
                        @pause="pauseProcessWork"
                        @resume="resumeProcessWork"
                        @stop="stopProcessWork"
                    />
                    <!-- 文件视图（状态/规范化 + 文件列表 + 摘要 + 预览 + 悬浮提示） -->
                    <fileView
                        v-if="viewMode=='file'"
                        :store="store"
                        :files="files"
                        :selected-file-index="selectedFileIndex"
                        :file-changes="fileChanges"
                        :missing-files="missingFiles"
                        :ignored-missing-files="ignoredMissingFiles"
                        :file-health="fileHealthMap"
                        :file-registry="fileRegistry"
                        :file-jobs="fileJobs"
                        :conversion-review="conversionReview"
                        :file-watch-state="fileWatchState"
                        :on-cleanup-missing="cleanupMissingFiles"
                        :on-import-files="importFilesIntoWorkspace"
                        :normalize-state="normalizeState"
                        :summary-state="summaryState"
                        :on-normalize-files="normalizeFiles"
                        :on-generate-file-summaries="generateFileSummaries"
                        :on-retry-file-job="retryFileJob"
                        :on-dismiss-file-job="dismissFileJob"
                        :on-clear-file-jobs="clearFinishedFileJobs"
                        :on-relink-missing="relinkMissingFile"
                        :on-show-missing-impact="showMissingFileImpact"
                        :on-ignore-missing="toggleIgnoreMissingFile"
                        :on-check-converted="checkConvertedSource"
                        :on-batch-convert="batchConvertSelectedFiles"
                        :on-batch-check="batchCheckConvertedFiles"
                        :on-rename-file="renameKbFile"
                        :on-resolve-conversion="resolveConversionReview"
                        :on-rollback-revision="rollbackFileRevision"
                        :on-save-file-content="saveEditableFileContent"
                        :on-dismiss-conversion="dismissConversionReview"
                        :current-file-summary="currentFileSummary"
                        :preview-content="previewContent"
                        :preview-loading="previewLoading"
                        :slice-stats="fileSliceStats"
                        :tooltip-visible="tooltipVisible"
                        :tooltip-data="tooltipData"
                        :tooltip-pos="tooltipPos"
                        :on-preview="previewFile"
                        :on-show-tooltip="showTooltip"
                        :on-hide-tooltip="hideTooltip"
                    />

                    <!-- 切片视图 -->
                    <!-- 切片视图（工具栏 + 卡片网格；逻辑/数据由父壳注入）
                         KeepAlive：切走再切回时复用已挂载的组件实例，不再重新创建 40+ 张卡片、
                         也不再重复 markdown/公式渲染（配合 block_md 的内容级 HTML 缓存）→ 切换标签页明显更快 -->
                    <KeepAlive>
                    <sliceView
                        v-if="viewMode=='slice'"
                        :store="store"
                        :model="model"
                        :documents="documents"
                        :document-name="documentName"
                        :blocks="blocks"
                        :filtered-blocks="filteredBlocks"
                        :displayed-blocks="displayedBlocks"
                        :displayed-count="displayedCount"
                        :has-more-blocks="hasMoreBlocks"
                        :is-loading-more="isLoadingMore"
                        :load-chunk-size="LOAD_CHUNK_SIZE"
                        :slice-view-cfg="sliceViewCfg"
                        :slice-zoom="sliceZoom"
                        :is-sliced="isSliced"
                        :is-embedded="isEmbedded"
                        :ingest-running="ingestRunning"
                        :incremental-running="incrementalRunning"
                        :embedded-count="embeddedCount"
                        :search-keyword="sliceSearchKeyword"
                        :on-search="(kw: string) => { sliceSearchKeyword = kw }"
                        :on-slice="sliceOnly"
                        :on-embed="embedBlocks"
                        :on-ingestion="runStrategyIngestion"
                        :on-incremental="runIncrementalUpdate"
                        :on-reset-zoom="resetSliceZoom"
                        :on-wheel="handleSliceWheel"
                        :on-load-more="loadMoreBlocks"
                        @change-document="(n: string) => { documentName = n }"
                    />
                    </KeepAlive>
                    
                    <!-- 本体视图 -->
                    <div v-if="viewMode=='ontology'" style="display: flex;flex-direction: column;height:100%;">
                        <OntologyViewer
                            :ontology-data="ontologyData"
                            :blocks="blocksWithId"
                            :files="files"
                            :community-result="communityResult"
                            :build-progress="buildProgress"
                            :build-progress-percent="buildProgressPercent"
                            :build-progress-text="buildProgressText"
                            :model-ontology-batch-size="model.ontologyBatchSize"
                            :community-reports-count="communityReports.length"
                            :community-reports="communityReports"
                            :report-progress="reportProgress"
                            :report-progress-text="reportProgressText"
                            :questions="questionBank"
                            :focus-node-id="ontologyFocusId"
                            :relation-types-text="model.ontologyRelationTypes"
                            @node-click="handleNodeClick"
                            @block-click="handleBlockClick"
                            @start-build="startBuildOntology"
                            @pause-build="pauseBuildOntology"
                            @stop-build="stopBuildOntology"
                            @continue-build="continueBuildOntology"
                            @detect-communities="detectCommunities"
                            @generate-reports="generateCommunityReportsAction"
                            @pause-reports="pauseCommunityReports"
                            @continue-reports="continueCommunityReports"
                            @stop-reports="stopCommunityReports"
                            @re-reason-community="reReasonCommunity"
                            @update-batch-size="(v: number) => setOntologyBatchSize(v)"
                            @update-total-nodes="(v: number) => ontologyTotalNodes = v"
                            @link-concepts="handleManualLink"
                            @state-message="(s: string) => kb_state = s"
                            style="flex:1;overflow: hidden;"
                        />
                    </div>

                    <!-- 知识核对（P0：证据 + 人工状态，不自动裁决） -->
                    <reviewView
                        v-if="viewMode=='review'"
                        :store="store"
                        :entities="reviewEntities"
                        :relations="reviewRelations"
                        :blocks="blocks"
                        :on-review="(kind: 'entity' | 'relation', id: string, status: KbEvidenceVerification, note?: string) => reviewKnowledgeItem(kind, id, status, note)"
                        :on-backfill-evidence="backfillEntityEvidence"
                        :on-view-block="viewBlockContent"
                        :relation-types-text="model.ontologyRelationTypes"
                        style="flex:1;min-height:0;"
                    />

                    <!-- 卡片视图 -->
                    <!-- 实体视图（实体卡片；搜索/推理/描述编辑等逻辑由父壳注入） -->
                    <cardView
                        v-if="viewMode=='card'"
                        :store="store"
                        :entity-cards="entityCards"
                        :filtered-entity-cards="filteredEntityCards"
                        :reasoning-cards-set="reasoningCardsSet"
                        :is-batch-reasoning="isBatchReasoning"
                        :batch-reasoning-progress="batchReasoningProgress"
                        :batch-reasoning-progress-text="batchReasoningProgressText"
                        :show-detail="showEntityCardDetail"
                        :selected="selectedEntityForCards"
                        :blocks="blocks"
                        :entity-card-detail-blocks="entityCardDetailBlocks"
                        :is-reasoning-detail="isReasoningDetail"
                        :editing="isEditingDescription"
                        :search-keyword="cardSearchKeyword"
                        :on-search="(kw: string) => { cardSearchKeyword = kw; handleCardSearch() }"
                        :on-add-entity="openAddEntityModal"
                        :on-clear-ontology="clearOntology"
                        :on-batch-reason="batchReasoningAllCards"
                        :on-stop-batch="stopBatchReasoning"
                        :on-select="selectEntityCard"
                        :on-delete="deleteEntity"
                        :on-close-detail="closeEntityCardDetail"
                        :on-reason-detail="reasonSingleCardFromDetail"
                        :on-toggle-edit="toggleDescriptionEditing"
                        :on-save-description="saveDescriptionToGlobal"
                        :on-review-entity="(id: string, status: KbEvidenceVerification, note?: string) => reviewKnowledgeItem('entity', id, status, note)"
                        :on-backfill-evidence="backfillEntityEvidence"
                        :on-view-block="viewBlockContent"
                        :on-get-file-icon="getFileIcon"
                        :on-get-block-file-info="getBlockFileInfo"
                        :build-progress="buildProgress"
                        :build-progress-percent="buildProgressPercent"
                        :build-progress-text="buildProgressText"
                        :on-start-build="startBuildOntology"
                        :on-pause-build="pauseBuildOntology"
                        :on-stop-build="stopBuildOntology"
                        :on-continue-build="continueBuildOntology"
                    />

                    <!-- 设置视图 -->
                    <div v-if="viewMode=='set'" style="display:flex;height:100%;width:100%;">
                        <configManager
                            :store="store"
                            :model="model"
                            :entities="reviewEntities"
                            :relations="graphRelations"
                            :wiki-kb-key="processingStatusPath"
                            :getModel="getModel"
                            :initial-group="configGroup"
                            @updateState="(state:any) => kb_state = state"
                            @loadKnowledgeBase="handleLoadKnowledgeBase"
                            @kbDescriptionSaved="handleKbDescriptionSaved"
                            @kbRenamed="handleKbRenamed"
                            @strategiesChanged="refreshStrategies"
                            @embed-model-change="handleEmbedModelChange"
                        />
                    </div>

                </div>
            </div>

        <!-- 问题视图（常驻保活：v-show 切走不销毁组件，独立性评审等会话内状态 / 滚动位置得以保留） -->
        <div v-show="viewMode=='question'" class="question-view-host">
            <questionView
                ref="questionViewRef"
                :model="model"
                :kb-path="currentKbPath || lastLoadedKbPath || ''"
                :question-bank="questionBank"
                :blocks="blocks"
                :files="files"
                :extract-progress="extractProgress"
                :extract-progress-percent="extractProgressPercent"
                :extract-progress-text="extractProgressText"
                :get-model="getModel"
                :on-start-extract="startExtract"
                :on-pause-extract="pauseExtract"
                :on-stop-extract="stopExtract"
                :on-continue-extract="continueExtract"
                :on-apply-question-bank="applyQuestionBank"
                :on-add-manual-question="addManualQuestion"
                :on-remove-question="removeQuestionById"
                :on-update-question="updateQuestionById"
                :on-embed-missing="embedMissingQuestionVectors"
                :on-clear-questions="clearAllQuestions"
                @update-state="(s: any) => kb_state = s"
                @update-live-state="(s: any) => kbLiveState = s"
                @update-review-bad="(n: number) => questionBadCount = n"
                @update-review-status="(s: string) => questionReviewStatus = s"
                @update-review-running="(b: boolean) => questionReviewRunning = b"
            />
        </div>

        <!-- 测试视图（常驻保活：切换视图不销毁组件，批量测试可在后台继续运行） -->
        <div v-show="viewMode=='test'" class="test-view-host">
            <testManager
                :store="store"
                :blocks="blocks"
                :kb-path="currentKbPath || lastLoadedKbPath || ''"
                :files="files"
                :model="model"
                :getModel="getModel"
                :globalEntities="globalEntities"
                :getCurrentOntologyContext="getCurrentOntologyContext"
                :communityReports="communityReports"
                :communityResult="communityResult"
                :chatWithOntology="chatWithOntology"
                :testCases="testCases"
                :testData="testData"
                :onRefreshTestCases="refreshTestCasesFromBank"
                :fileIndex="fileIndex"
                :questionVectorsByBlock="questionVectorsByBlockCache"
                :strategyVersion="strategyVersion"
                :ensureCommunityReports="ensureCommunityReports"
                :ensureSliceVectors="ensureTestVectors"
                :ensureQuestionVectors="embedMissingQuestionVectors"
                :questionBankCount="questionBank.length"
                :questionVectorMissing="questionVectorMissingCount"
                :onTestEmbedChange="handleTestEmbedModelChange"
                @testCasesChange="onTestCasesChange"
                @testDataChange="onTestDataChange"
                @updateState="(state:any) => kb_state = state"
                @updateLiveState="(state:any) => kbLiveState = state"
                @updateDedupProgress="(p:any) => dedupProgress = p"
            />
        </div>

            </div><!-- module-content -->
        </div><!-- module-body -->

        <!-- 考试模块已迁移至「学习」主面板（components/learning/examView.vue） -->

        <!-- 手动添加实体模态框 -->
        <div v-if="showAddEntityModal" class="modal-overlay" @click.self="closeAddEntityModal">
            <div class="modal-content" @keydown="handleModalKeydown">
                <div class="modal-header">
                    <h3>{{ store.locales == 'zh' ? '手动添加实体' : 'Add Entity Manually' }}</h3>
                    <button class="modal-close" @click="closeAddEntityModal" :disabled="isAddingEntity">
                        <i class="fa fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <div class="modal-description">
                        {{ store.locales == 'zh' ? 
                            '输入实体名称，系统将自动在所有切片中搜索匹配的内容，关联相关切片，并生成描述。' : 
                            'Enter entity name, the system will automatically search all slices for matching content, associate relevant slices, and generate a description.' 
                        }}
                    </div>
                    <div class="modal-input-group">
                        <label for="newEntityNameInput">
                            {{ store.locales == 'zh' ? '实体名称：' : 'Entity Name:' }}
                        </label>
                        <input 
                            id="newEntityNameInput"
                            v-model="newEntityName" 
                            type="text"
                            :placeholder="store.locales == 'zh' ? '例如：装备、人物等...' : 'e.g., AI, Machine Learning, Contract Terms...'"
                            :disabled="isAddingEntity"
                            autocomplete="off"
                        />
                    </div>
                    
                    <!-- 新增：匹配统计显示 -->
                    <div v-if="newEntityName.trim()" class="match-stats">
                        <div class="match-stats-header">
                            <i class="fa fa-search"></i>
                            {{ store.locales == 'zh' ? '匹配结果' : 'Match Results' }}
                        </div>
                        <div class="match-stats-item" :class="{ 'match-warning': matchStats.matchedBlocksCount === 0, 'match-success': matchStats.matchedBlocksCount > 0 }">
                            <i class="fa fa-file-text-o"></i>
                            <span>{{ store.locales == 'zh' ? `匹配切片: ${matchStats.matchedBlocksCount} 个` : `Matched blocks: ${matchStats.matchedBlocksCount}` }}</span>
                        </div>
                        <div class="match-stats-item" :class="{ 'match-warning': matchStats.isDuplicate, 'match-success': !matchStats.isDuplicate && matchStats.matchedBlocksCount > 0 }">
                            <i class="fa" :class="matchStats.isDuplicate ? 'fa-exclamation-triangle' : 'fa-check-circle'"></i>
                            <span v-if="matchStats.isDuplicate">
                                {{ store.locales == 'zh' ? `实体已存在: "${matchStats.duplicateName}"，添加将更新关联切片` : `Entity already exists: "${matchStats.duplicateName}", adding will update associations` }}
                            </span>
                            <span v-else>
                                {{ store.locales == 'zh' ? '新实体，可直接添加' : 'New entity, ready to add' }}
                            </span>
                        </div>
                        <div v-if="matchStats.matchedFilePaths.length > 0" class="match-stats-item match-files">
                            <i class="fa fa-folder-open"></i>
                            <span>{{ store.locales == 'zh' ? `关联文件: ${matchStats.matchedFilePaths.length} 个` : `Associated files: ${matchStats.matchedFilePaths.length}` }}</span>
                            <div class="match-file-list" v-if="matchStats.matchedFilePaths.length <= 5">
                                <span v-for="filePath in matchStats.matchedFilePaths" :key="filePath" class="match-file-item">
                                    {{ filePath.split('/').pop() }}
                                </span>
                            </div>
                            <div v-else class="match-file-list">
                                <span class="match-file-item">{{ matchStats.matchedFilePaths.length }} {{ store.locales == 'zh' ? '个文件' : 'files' }}</span>
                            </div>
                        </div>
                    </div>
                    
                    <div v-if="addEntityError && !(matchStats.matchedBlocksCount === 0 && newEntityName.trim())" class="modal-error">
                        <i class="fa fa-exclamation-triangle"></i> {{ addEntityError }}
                    </div>
                    <div v-if="isAddingEntity" class="modal-loading">
                        <i class="fa fa-spinner fa-spin"></i> 
                        {{ store.locales == 'zh' ? '正在搜索切片并生成描述...' : 'Searching slices and generating description...' }}
                    </div>
                </div>
                <div class="modal-footer">
                    <button class="modal-btn modal-btn-cancel" @click="closeAddEntityModal" :disabled="isAddingEntity">
                        {{ store.locales == 'zh' ? '取消' : 'Cancel' }}
                    </button>
                    <button class="modal-btn modal-btn-confirm" @click="addEntityManually" :disabled="isAddingEntity || !newEntityName.trim() || matchStats.matchedBlocksCount === 0">
                        <i class="fa fa-plus"></i> 
                        {{ matchStats.isDuplicate ? (store.locales == 'zh' ? '更新并生成描述' : 'Update & Generate Description') : (store.locales == 'zh' ? '添加并生成描述' : 'Add & Generate Description') }}
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>
    
<style scoped>
    .main{
        display:flex;
        flex-direction: column;
        width:100%;
        height:calc(100% - 0px);
        overflow: hidden;
    }
    /* ====== 模块工具栏（40px）：路径 → 知识库版本 → 状态；右侧搜索 / 主按钮 / 更多 ====== */
    .module-toolbar {
        height: 40px;
        flex: 0 0 40px;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 8px;
        box-sizing: border-box;
        position: relative;
        z-index: 30;
        background: var(--menuColor);
        border-bottom: 1px solid var(--borderColor);
        user-select: none;
    }
    .mt-left {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1;
        min-width: 0;
    }
    .mt-right {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
    }
    .mt-config-btns {
        display: flex;
        align-items: center;
        gap: 2px;
        padding-left: 4px;
        border-left: 1px solid var(--borderColor);
    }
    .mt-config-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 26px;
        padding: 0 6px;
        box-sizing: border-box;
        border: 1px solid transparent;
        border-radius: 5px;
        background: transparent;
        color: var(--fontColor);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
    }
    .mt-config-btn:hover {
        background: var(--menuActiveColor);
        color: var(--fontActiveColor);
    }
    .mt-config-btn.active {
        border-color: var(--fontActiveColor);
        color: var(--fontActiveColor);
        background: var(--menuActiveColor);
    }
    .main.narrow .mt-config-btn span { display: none; }
    .mt-path,
    .mt-kb {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 26px;
        padding: 0 8px;
        box-sizing: border-box;
        border: 1px solid var(--borderColor);
        border-radius: 5px;
        background: var(--backgroundColor);
        color: var(--fontColor);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
        min-width: 0;
    }
    .mt-path:hover,
    .mt-kb:hover {
        border-color: var(--fontActiveColor);
    }
    .mt-path {
        max-width: 180px;
    }
    /* 路径选择器：按钮 + 下拉面板（面板样式复用 .mt-menu，与知识库版本菜单同一套） */
    .mt-path-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-width: 0;
    }
    .mt-path-caret {
        flex: 0 0 auto;
        font-size: 9px;
        opacity: .55;
    }
    .mt-path-menu {
        left: 0;
        min-width: 260px;
        max-width: min(420px, 80vw);
    }
    /* 路径可能很长：菜单项里显示文件夹名，完整路径走 title；路径次要信息用弱化颜色小字 */
    .mt-path-menu .mt-menu-label {
        flex: 1;
        min-width: 0;
    }
    .mt-path span,
    .mt-kb-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .mt-kb {
        max-width: 240px;
    }
    .mt-kb .fa-database {
        opacity: .7;
        flex: 0 0 auto;
    }
    .mt-kb .fa-angle-down {
        opacity: .55;
        flex: 0 0 auto;
    }
    .mt-sep {
        width: 1px;
        height: 16px;
        flex: 0 0 1px;
        background: var(--borderColor);
    }
    .mt-section-title {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 13px;
        font-weight: 600;
        color: var(--fontColor);
    }
    .mt-dot {
        width: 6px;
        height: 6px;
        flex: 0 0 6px;
        border-radius: 50%;
        margin-left: 1px;
    }
    .mt-dot.ok {
        background: #2e7d32;
    }
    .mt-dot.warn {
        background: #d48806;
    }
    .mt-health {
        font-size: 10px;
        color: var(--fontColor);
        opacity: .55;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
    }
    .mt-icon-btn {
        width: 26px;
        height: 26px;
        flex: 0 0 26px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 1px solid transparent;
        border-radius: 5px;
        background: transparent;
        color: var(--fontColor);
        font-size: 12px;
        cursor: pointer;
        padding: 0;
    }
    .mt-icon-btn:hover {
        background: var(--menuActiveColor);
        color: var(--fontActiveColor);
    }
    .mt-secondary {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 26px;
        padding: 0 8px;
        box-sizing: border-box;
        border: 1px solid var(--fontActiveColor);
        border-radius: 5px;
        background: transparent;
        color: var(--fontActiveColor);
        font: inherit;
        font-size: 11px;
        white-space: nowrap;
        cursor: pointer;
    }
    .mt-secondary:hover:not(:disabled) { background: var(--menuActiveColor); }
    .mt-secondary:disabled { opacity: .6; cursor: default; }
    /* 「保存当前版本」：次级按钮 */
    .mt-save-version {
        height: 26px;
    }
    .main.narrow .mt-save-version span { display: none; }
    .mt-kb-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-width: 0;
    }
    .mt-menu-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1;
    }
    .mt-menu {
        position: absolute;
        top: 31px;
        z-index: 2;
        min-width: 220px;
        max-height: 60vh;
        overflow-y: auto;
        padding: 4px;
        box-sizing: border-box;
        background: var(--menuColor);
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, .2);
    }
    .mt-kb-menu {
        left: 0;
    }
    .mt-menu-item {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 8px;
        box-sizing: border-box;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--fontColor);
        font: inherit;
        font-size: 12px;
        text-align: left;
        cursor: pointer;
    }
    .mt-menu-item:hover {
        background: var(--menuActiveColor);
    }
    .mt-menu-item.active {
        color: var(--fontActiveColor);
        font-weight: 600;
    }
    .mt-menu-item:disabled {
        opacity: .45;
        cursor: default;
    }
    .mt-menu-item i.fa {
        width: 14px;
        flex: 0 0 14px;
        text-align: center;
        font-size: 11px;
        opacity: .75;
    }
    .mt-menu-label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .mt-menu-tag {
        flex: 0 0 auto;
        font-size: 9px;
        line-height: 15px;
        padding: 0 5px;
        border: 1px solid var(--borderColor);
        border-radius: 3px;
        opacity: .6;
    }
    .mt-menu-empty {
        padding: 8px;
        font-size: 11px;
        opacity: .55;
    }
    .mt-menu-sep {
        height: 1px;
        margin: 4px 2px;
        background: var(--borderColor);
    }

    /* ====== 壳层主体：左栏 + 内容 / 窄屏一级列表 ====== */
    .module-body {
        flex: 1;
        min-height: 0;
        display: flex;
        overflow: hidden;
        background: var(--backgroundColor);
    }
    .module-content {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }
    .main.narrow .module-toolbar {
        gap: 4px;
        padding: 0 6px;
    }
    .main.narrow .mt-left {
        gap: 4px;
    }
    .main.narrow .mt-kb {
        max-width: 46vw;
    }
    .main.narrow .mt-path {
        display: none;
    }
    /* ====== 问答视图 ====== */
    .qa-view {
        display: flex;
        flex-direction: row;
        flex: 1;
        min-height: 0;
        min-width: 0;
        overflow: hidden;
    }
    /* 问答主区域（左侧） */
    .qa-main {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        container-type: inline-size;
    }
    /* 输出区：空闲态知识图谱 / 生成后文字回答 */
    .qa-stage {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        padding: 8px 10px 0;
        box-sizing: border-box;
    }
    .qa-answer-col {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
    }
    /* 开始问答后：图谱移到右侧，回答留在左侧 */
    .qa-stage.qa-side {
        flex-direction: row;
        gap: 8px;
    }
    .qa-graph-side {
        width: 38%;
        min-width: 260px;
        max-width: 420px;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-left: 8px;
        border-left: 1px solid var(--borderColor);
        box-sizing: border-box;
    }
    .qa-graph-side .kbg {
        flex: 1;
        min-height: 0;
    }
    .qa-node-desc {
        flex: 0 0 auto;
        max-height: 36%;
        overflow-y: auto;
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        padding: 8px 10px;
        background: var(--menuColor);
        box-sizing: border-box;
    }
    .qa-kbg-actions { display: flex; align-items: center; gap: 3px; margin-left: auto; }
    .qa-side-tabs {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
        padding: 2px;
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        background: var(--menuColor);
    }
    .qa-side-tab {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 22px;
        padding: 0 8px;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--fontColor);
        font-size: 10px;
        cursor: pointer;
        white-space: nowrap;
    }
    .qa-side-tab:hover { background: var(--menuActiveColor); }
    .qa-side-tab.on { background: var(--menuActiveColor); color: var(--fontActiveColor); }
    .qa-side-tab-mini { padding: 0 6px; margin-left: auto; }
    .qa-side-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 14px;
        height: 14px;
        padding: 0 4px;
        border-radius: 7px;
        background: var(--fontActiveColor);
        color: var(--backgroundColor);
        font-size: 9px;
    }
    .qa-kbg-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        height: 22px;
        padding: 0 6px;
        border: 1px solid var(--borderColor);
        border-radius: 4px;
        background: var(--backgroundColor);
        color: var(--fontColor);
        font-size: 10px;
        cursor: pointer;
    }
    .qa-kbg-btn:hover { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
    .qa-side-list {
        flex: 1;
        min-height: 0;
        max-height: 100%;
        overflow-y: auto;
        border: 1px solid var(--borderColor);
        border-radius: 7px;
        padding: 6px;
        box-sizing: border-box;
    }
    .qa-side-head {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 2px 6px;
        font-size: 11px;
        font-weight: 600;
        border-bottom: 1px solid var(--borderColor);
        margin-bottom: 5px;
    }
    .qa-side-head .qa-kbg-btn { padding: 0 5px; }
    .qa-side-count { margin-left: auto; opacity: .55; font-weight: 400; }
    .qa-list-item {
        padding: 7px 8px;
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        margin-bottom: 5px;
        background: var(--backgroundColor);
        cursor: pointer;
        transition: border-color .15s, background-color .15s;
    }
    .qa-list-item:hover { border-color: var(--fontActiveColor); background: var(--menuActiveColor); }
    .qa-list-item-head { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 11px; color: var(--fontColor); }
    .qa-list-item-head b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .qa-list-item-head .fa { color: var(--fontActiveColor); flex: 0 0 auto; }
    .qa-list-item-tag { margin-left: auto; flex: 0 0 auto; font-size: 9px; opacity: .55; }
    .qa-list-item-score { flex: 0 0 auto; font-size: 9px; color: var(--fontActiveColor); }
    .qa-list-item-meta { font-size: 9px; opacity: .5; margin-top: 2px; }
    .qa-list-item-desc { font-size: 10px; line-height: 1.45; opacity: .75; margin-top: 3px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    @container (max-width: 760px) {
        .qa-stage.qa-side {
            flex-direction: column;
        }
        .qa-graph-side {
            width: auto;
            min-width: 0;
            max-width: none;
            max-height: 44%;
            padding-left: 0;
            padding-top: 6px;
            border-left: 0;
            border-top: 1px solid var(--borderColor);
        }
    }
    /* 输入卡片（复刻主页输入栏：textarea + 左下 chips + 右下发送） */
    .qa-composer-wrap {
        flex: 0 0 auto;
        box-sizing: border-box;
        padding: 8px 10px 10px;
        background: var(--backgroundColor);
    }
    .qa-composer {
        box-sizing: border-box;
        width: 100%;
        padding: 8px 10px 6px;
        border: 1px solid var(--borderColor);
        border-radius: 10px;
        background: var(--backgroundColor);
        box-shadow: 0 10px 30px rgba(0, 0, 0, .07);
        container-type: inline-size;
    }
    .qa-composer-input {
        box-sizing: border-box;
        width: 100%;
        min-height: 54px;
        max-height: 120px;
        padding: 6px 6px 2px;
        border: 0;
        border-radius: 6px;
        outline: none;
        resize: none;
        background: var(--backgroundColor);
        color: var(--fontColor);
        font: inherit;
        font-size: 12px;
        line-height: 1.5;
    }
    .qa-composer-input::placeholder {
        color: var(--fontColor);
        opacity: .45;
    }
    .qa-composer-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
        margin-top: 4px;
    }
    .qa-select {
        width: 120px;
        height: 29px;
        box-sizing: border-box;
        padding: 0 6px;
        border: 1px solid var(--borderColor);
        border-radius: 4px;
        background: var(--menuColor);
        color: var(--fontColor);
        font: inherit;
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        outline: none;
        flex: 0 0 auto;
        max-width: 140px;
        margin: 0px
    }
    .qa-select:hover,
    .qa-select:focus {
        border-color: var(--fontActiveColor);
        color: var(--fontActiveColor);
    }
    .qa-select-num {
        width: 52px;
        max-width: 52px;
        text-align: center;
    }
    .qa-select-mode {
        width: 104px;
        max-width: 104px;
    }
    .qa-send-btn {
        margin-left: auto;
        width: 30px;
        height: 29px;
        flex: 0 0 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--fontColor);
        font-size: 13px;
        cursor: pointer;
    }
    .qa-send-btn:hover:not(:disabled) {
        background: var(--menuActiveColor);
        color: var(--fontActiveColor);
    }
    .qa-send-btn:disabled {
        opacity: .4;
        cursor: not-allowed;
    }
    /* 问答结果滚动区 */
    .qa-result-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        border: 1px solid var(--borderColor);
        margin: 0;
        border-radius: 6px;
    }
    .qa-result-actions {
        display: flex;
        justify-content: flex-end;
        padding: 0 8px 8px;
    }
    .qa-wiki-sediment-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 25px;
        padding: 0 8px;
        border: 1px solid var(--borderColor);
        border-radius: 4px;
        background: var(--menuColor);
        color: var(--fontColor);
        font: inherit;
        font-size: 10px;
        cursor: pointer;
    }
    .qa-wiki-sediment-btn:hover {
        border-color: var(--fontActiveColor);
        color: var(--fontActiveColor);
        background: var(--menuActiveColor);
    }
    /* 图谱 ↔ 文字：生成开始时替换，带淡入/位移 */
    .qa-swap-enter-active,
    .qa-swap-leave-active {
        transition: opacity .26s ease, transform .26s ease;
    }
    .qa-swap-enter-from {
        opacity: 0;
        transform: translateY(10px) scale(.992);
    }
    .qa-swap-leave-to {
        opacity: 0;
        transform: translateY(-8px) scale(1.004);
    }
    /* ====== 问答右侧面板（推理路径 / 佐证 tab 切换） ====== */
    .qa-right-panel {
        border-left: 1px solid var(--borderColor);
        flex-shrink: 0;
        width: 320px;
        min-width: 220px;
        max-width: 45%;
        display: flex;
        flex-direction: column;
        background: var(--backgroundColor);
    }
    .qa-right-tabs {
        display: flex;
        flex-direction: row;
        align-items: stretch;
        gap: 2px;
        padding: 4px 4px 0 4px;
        background: var(--menuColor);
        flex-shrink: 0;
    }
    .qa-right-tab {
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        padding: 4px 6px;
        font-size: 11px;
        color: var(--fontColor);
        background: transparent;
        border: 1px solid transparent;
        border-bottom: none;
        border-radius: 4px 4px 0 0;
        cursor: pointer;
        user-select: none;
        opacity: .75;
        transition: all .12s;
    }
    .qa-right-tab:hover { opacity: 1; color: var(--fontActiveColor); }
    .qa-right-tab.on {
        opacity: 1;
        color: var(--fontActiveColor);
        font-weight: 600;
        background: var(--backgroundColor);
        border-color: var(--borderColor);
    }
    .qa-right-tab .fa { font-size: 11px; }
    .qa-right-body {
        flex: 1;
        overflow-y: auto;
        padding: 5px;
    }
    .qa-agent-step {
        border: 1px solid var(--borderColor);
        border-radius: 4px;
        padding: 4px 5px;
        margin-bottom: 4px;
        background: var(--backgroundColor);
    }
    .qa-agent-step-head {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .qa-agent-step-round {
        font-size: 10px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--fontActiveColor);
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }
    .qa-agent-step-tool {
        font-size: 11px;
        font-weight: 500;
        color: var(--fontColor);
    }
    .qa-agent-step-kind {
        font-size: 9px; padding: 0 4px; line-height: 14px; border-radius: 3px; white-space: nowrap;
        border: 1px solid var(--borderColor); color: var(--borderColor);
    }
    .qa-agent-step-kind.prefetch { border-color: #607D8B; color: #607D8B; }
    .qa-agent-step-kind.tool { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
    .qa-agent-step-kind.fallback { border-color: #FF9800; color: #FF9800; }
    .qa-agent-step-kind.model { border-color: var(--borderColor); color: var(--fontColor); opacity: .7; }
    .qa-agent-step-note { font-size: 9px; color: var(--fontColor); opacity: .7; }
    .qa-agent-step-status {
        font-size: 9px;
        margin-left: auto;
        display: flex;
        align-items: center;
        gap: 3px;
        flex-shrink: 0;
    }
    .qa-agent-step-status.running { color: #409EFF; }
    .qa-agent-step-status.done { color: #67C23A; }
    .qa-agent-step-status.error { color: #F56C6C; }
    .qa-agent-step-args {
        font-size: 9px;
        color: var(--borderColor);
        margin-top: 3px;
        word-break: break-all;
    }
    .qa-agent-step-result {
        font-size: 10px;
        color: var(--fontColor);
        line-height: 1.4;
        margin-top: 2px;
        max-height: 100px;
        overflow-y: auto;
        word-break: break-all;
        white-space: pre-wrap;
    }

    /* ====== 其他内容视图 ====== */
    .content-view {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        overflow: hidden;
    }
    /* 问题视图常驻容器（v-show 保活：切走不销毁组件，独立性评审等会话内状态 / 滚动位置保留） */
    .question-view-host {
        display: flex;
        flex: 1;
        min-height: 0;
        width: 100%;
        overflow: hidden;
    }
    /* 测试视图常驻容器（v-show 保活：切走不销毁组件，批量测试可在后台继续运行） */
    .test-view-host {
        display: flex;
        flex: 1;
        min-height: 0;
        width: 100%;
        overflow: hidden;
    }

    /* ====== 佐证条目样式（在右侧 tab 面板内复用） ====== */
    .evidence-item {
        border: 1px solid var(--borderColor);
        border-radius: 4px;
        padding: 5px;
        margin-bottom: 5px;
        background: var(--backgroundColor);
    }
    .evidence-item-head {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 3px;
    }
    .evidence-idx {
        font-size: 10px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--fontActiveColor);
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }
    .evidence-label {
        font-size: 11px;
        font-weight: 500;
        color: var(--fontColor);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .evidence-method {
        font-size: 9px;
        color: #9b59b6;
        background: rgba(155, 89, 182, 0.1);
        padding: 1px 4px;
        border-radius: 8px;
        flex-shrink: 0;
    }
    .evidence-score {
        font-size: 10px;
        color: #FF9800;
        margin-left: auto;
        flex-shrink: 0;
    }
    .evidence-content {
        font-size: 10px;
        color: var(--fontColor);
        line-height: 1.4;
        margin-top: 2px;
        min-width: 0;
    }
    .evidence-reason {
        font-size: 9px;
        color: var(--borderColor);
        margin-top: 3px;
        display: -webkit-box;
        line-clamp: 2;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .button{
        background-color: var(--menuColor);
        border: 0px;
        height:29px;
        min-width:29px;
        padding:0px;
        line-height:29px;
        margin:0px;
    }
    .button.active{
        border: 1px solid var(--fontActiveColor);
        color: var(--fontActiveColor);
        background: rgba(33, 150, 243, 0.12);
    }
    .button.disabled {
        opacity: 0.5;
        pointer-events: none;
    }
    /* ==================== 模态框样式 ==================== */
    .modal-overlay {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
        backdrop-filter: blur(2px);
    }
    
    .modal-content {
        background: var(--backgroundColor);
        border: 1px solid var(--borderColor);
        border-radius: 8px;
        width: 450px;
        max-width: calc(90vw / var(--ui-zoom, 1));
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        animation: modalSlideIn 0.3s ease;
    }
    
    @keyframes modalSlideIn {
        from {
            opacity: 0;
            transform: translateY(-20px) scale(0.95);
        }
        to {
            opacity: 1;
            transform: translateY(0) scale(1);
        }
    }
    
    .modal-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 6px 8px;
        border-bottom: 1px solid var(--borderColor);
    }
    
    .modal-header h3 {
        margin: 0;
        font-size: 14px;
        color: var(--fontColor);
        display: flex;
        align-items: center;
        gap: 8px;
    }
    
    .modal-header h3::before {
        content: '\f067';
        font-family: 'Font Awesome 5 Free';
        font-weight: 900;
        color: var(--fontActiveColor);
        font-size: 12px;
    }
    
    .modal-close {
        background: none;
        border: none;
        color: var(--borderColor);
        cursor: pointer;
        padding: 4px 8px;
        border-radius: 4px;
        font-size: 16px;
        transition: all 0.2s;
    }
    
    .modal-close:hover {
        background: rgba(244, 67, 54, 0.1);
        color: #f44336;
    }
    
    .modal-close:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }
    
    .modal-body {
        padding: 8px;
    }
    
    .modal-description {
        font-size: 11px;
        color: var(--borderColor);
        line-height: 1.5;
        padding: 8px 12px;
        background: rgba(33, 150, 243, 0.05);
        border-radius: 6px;
        border-left: 3px solid var(--fontActiveColor);
    }
    
    .modal-input-group {
        margin-bottom: 5px;
    }
    
    .modal-input-group label {
        display: block;
        font-size: 12px;
        color: var(--fontColor);
        font-weight: 500;
    }
    
    .modal-input-group input {
        width: 100%;
        margin: 0px;
        padding: 8px 12px;
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        background: var(--backgroundColor);
        color: var(--fontColor);
        font-size: 13px;
        box-sizing: border-box;
        transition: border-color 0.2s;
    }
    
    .modal-input-group input:focus {
        outline: none;
        border-color: #2196F3;
        box-shadow: 0 0 0 2px rgba(33, 150, 243, 0.1);
    }
    
    .modal-input-group input:disabled {
        opacity: 0.6;
        cursor: not-allowed;
    }
    
    .modal-error {
        font-size: 11px;
        color: #f44336;
        padding: 8px 12px;
        background: rgba(244, 67, 54, 0.05);
        border-radius: 6px;
        border-left: 3px solid #f44336;
        margin-top: 5px;
        display: flex;
        align-items: center;
        gap: 6px;
    }
    
    .modal-loading {
        font-size: 11px;
        color: #FF9800;
        padding: 8px 12px;
        background: rgba(255, 152, 0, 0.05);
        border-radius: 6px;
        border-left: 3px solid #FF9800;
        margin-bottom: 12px;
        display: flex;
        align-items: center;
        gap: 6px;
    }
    
    .modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        padding: 6px 8px;
        border-top: 1px solid var(--borderColor);
    }
    
    .modal-btn {
        padding: 8px 16px;
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        font-size: 12px;
        cursor: pointer;
        transition: all 0.2s;
        display: flex;
        align-items: center;
        gap: 6px;
        background: var(--backgroundColor);
        color: var(--fontColor);
    }
    
    .modal-btn:hover:not(:disabled) {
        transform: translateY(-1px);
    }
    
    .modal-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }
    
    .modal-btn-cancel:hover:not(:disabled) {
        background: rgba(158, 158, 158, 0.1);
    }
    
    .modal-btn-confirm {
        background: var(--fontActiveColor);
        color: white;
        border-color: var(--borderColor);
    }
    
    .modal-btn-confirm:hover:not(:disabled) {
        background: #1976D2;
        border-color: #1976D2;
        box-shadow: 0 2px 8px rgba(33, 150, 243, 0.3);
    }
    
    .match-stats {
        background: var(--backgroundColor);
        border: 1px solid var(--borderColor);
        border-radius: 6px;
        padding: 8px 12px;
    }

    .match-stats-header {
        font-size: 11px;
        font-weight: 500;
        color: #2196F3;
        margin-bottom: 8px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding-bottom: 4px;
        border-bottom: 1px solid var(--borderColor);
    }

    .match-stats-item {
        font-size: 10px;
        padding: 4px 0;
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .match-stats-item i {
        width: 14px;
        font-size: 10px;
    }

    .match-stats-item.match-warning {
        color: #FF9800;
    }

    .match-stats-item.match-success {
        color: #4CAF50;
    }

    .match-stats-item.match-files {
        color: var(--fontColor);
        flex-wrap: wrap;
    }

    .match-file-list {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-left: 20px;
    }

    .match-file-item {
        font-size: 9px;
        background: rgba(33, 150, 243, 0.1);
        padding: 2px 6px;
        border-radius: 10px;
        color: var(--fontColor);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    /* ==================== 卡片视图样式（已迁移至 cardView.vue，此处移除） ==================== */
    
    ::-webkit-scrollbar {
        width: 4px;
        height: 4px;
    }
    
    ::-webkit-scrollbar-track {
        background: var(--backgroundColor);
    }
    
    ::-webkit-scrollbar-thumb {
        background: var(--borderColor);
        border-radius: 2px;
    }
    /* 输入卡片变窄时：select 收窄、换行，不把输入框压成一条缝 */
    @container (max-width: 560px) {
        .qa-composer-controls {
            gap: 4px;
        }
        .qa-select {
            max-width: 110px;
        }
        .qa-select-num {
            width: 46px;
            max-width: 46px;
        }
    }
    /* P0：问答证据可点击定位回原切片 */
    .evidence-clickable { cursor: pointer; transition: border-color .15s ease, background .15s ease; }
    .evidence-clickable:hover { border-color: #2196F3; background: rgba(33, 150, 243, .06); }
    .evidence-locate { margin-left: auto; color: #2196F3; font-size: 9px; white-space: nowrap; }
</style>
