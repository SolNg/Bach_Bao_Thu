<script setup lang="ts">
import Collapsible from '@/components/Collapsible.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import BbsSelect from '@/components/BbsSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { currentPresetAvailable, fetchModels, listStPresetNames, testChannel } from '@/api/client';
import { apiSettings, newChannel, resolveVectorModel, sanitizeTagName, type ApiChannel, type PresetMode, type Verbosity } from '@/api/settings';
import { resolvePresetSelection } from '@/memory/presetMode';
import { getContext } from '@/st/context';
import {
  JAILBREAK_PROMPT,
  RESUMMARY2_MACROS,
  RESUMMARY2_PROMPT,
  RESUMMARY_MACROS,
  RESUMMARY_PROMPT,
  SUMMARY_MACROS,
  SUMMARY_PROMPT,
  type PromptMacro,
} from '@/memory/prompts';
import { TIME_TAG_PROMPT } from '@/memory/timeTag';
import { clearVectorIndex, syncVectorIndex } from '@/memory/vector';
import { resetVectorStoreProbe, vectorBackendKind } from '@/memory/vector/store';
import { checkForUpdate, performUpdate, updateState } from '@/memory/update';
import { recallDebug } from '@/memory/vector/debug';
import { computeCarryoverPlan, createNewChatWithCarryover, type CarryoverPlan } from '@/memory/carryover';
import { computeMigrationPlan, runHoraeMigration, type MigrationPlan } from '@/memory/migrate';
import { ui, THEMES, ORB_SHAPES, type NavPosition } from '@/state/ui';
import { uploadOrbImage } from '@/st/upload';
import { toast } from '@/st/toast';
import { versionedAssetUrl } from '@/version';
import { computed, nextTick, onMounted, ref } from 'vue';

const navOptions: { value: NavPosition; label: string }[] = [
  { value: 'auto', label: 'Tự động' },
  { value: 'top', label: 'Trên cùng' },
  { value: 'bottom', label: 'Dưới cùng' },
];

/**
 * 思考强度候选:各家取值的并集,**不是**某一家的官方列表。
 * auto 是显式选项(值为空串 = 不发送该参数),不是「留空」。
 * 取值不做校验,原样发给端点(见 ApiChannel.reasoningEffort)。
 */
const REASONING_EFFORT_OPTIONS = [
  { value: '', label: 'auto' },
  { value: 'minimal', label: 'minimal' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

const VERBOSITY_OPTIONS: { value: Verbosity; label: string }[] = [
  { value: 'detailed', label: 'Chi tiết' },
  { value: 'concise', label: 'Ngắn gọn' },
];

/** 任务指派下拉:空串 = 跟随主 API,其余为副渠道 id(未命名渠道给个占位名,免空白选项) */
const channelOptions = computed(() => [
  { value: '', label: 'Theo API chính' },
  ...apiSettings.channels.map(c => ({ value: c.id, label: c.name || 'Kênh chưa đặt tên' })),
]);

/* —— 提示词组装方式:独立组装 / 借 ST 预设(需酒馆助手)。偏好挂在「API」上而非任务上:
   主 API 一份,各副渠道各一份,经共享存储与柏宝绘同步(两边设的是同一份)。 —— */
const PRESET_MODE_OPTIONS: { value: PresetMode; label: string }[] = [
  { value: 'independent', label: 'Tự ghép prompt' },
  { value: 'current-preset', label: 'Dùng preset ST hiện tại' },
  { value: 'named-preset', label: 'Dùng preset chỉ định' },
];
/** 有任一任务跟随主 API 时才需要在外面露出主 API 的组装方式 */
const anyTaskOnMainApi = computed(() => !apiSettings.assignments.summary || !apiSettings.assignments.resummary);
const stPresetNames = ref<string[]>([]);
const presetHelperMissing = ref(false);
function refreshStPresetNames(): void {
  presetHelperMissing.value = !currentPresetAvailable();
  stPresetNames.value = listStPresetNames();
  // 顺带清掉已被删除的指定预设(TH 读不到列表时不动,见 resolvePresetSelection)
  const removed = new Set(
    (['summary', 'resummary'] as const).map(task => resolvePresetSelection(task).removedPreset).filter(Boolean),
  );
  for (const name of removed) toast(`Preset chỉ định「${name}」không còn tồn tại, đã chuyển về Tự ghép prompt`, 'warning');
}
const mainPresetModeSel = computed<string>({
  get: () => apiSettings.apiPresets.mainApi.mode,
  set: v => {
    const next = v as PresetMode;
    apiSettings.apiPresets.mainApi = {
      mode: next,
      presetName: next === 'named-preset' ? apiSettings.apiPresets.mainApi.presetName : '',
    };
    if (next !== 'independent') refreshStPresetNames();
  },
});
const mainPresetNameSel = computed<string>({
  get: () => apiSettings.apiPresets.mainApi.presetName,
  set: v => (apiSettings.apiPresets.mainApi = { mode: 'named-preset', presetName: v }),
});
function stPresetOptions(saved: string) {
  const options = [
    { value: '', label: stPresetNames.value.length ? 'Hãy chọn preset ST' : 'Không đọc được preset ST nào' },
    ...stPresetNames.value.map(name => ({ value: name, label: name })),
  ];
  // 列表暂时读不到时仍显示已保存值;确认被删除时 resolvePresetSelection 已回退并清空它
  if (saved && !stPresetNames.value.includes(saved)) options.push({ value: saved, label: saved });
  return options;
}
const mainPresetOptions = computed(() => stPresetOptions(apiSettings.apiPresets.mainApi.presetName));
onMounted(() => {
  if (apiSettings.apiPresets.mainApi.mode !== 'independent') refreshStPresetNames();
});

/* —— 悬浮球自定义图标:选图 → 压缩上传到 ST 服务器 → 存路径串(跨设备同步) —— */
const orbFileInput = ref<HTMLInputElement | null>(null);
const orbUploading = ref(false);
function pickOrbImage() {
  orbFileInput.value?.click();
}
async function onOrbFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // 复位,允许重复选同一文件
  if (!file) return;
  orbUploading.value = true;
  try {
    ui.orbImage = await uploadOrbImage(file);
    toast('Đã cập nhật biểu tượng nút nổi', 'success');
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Tải lên thất bại', 'error');
  } finally {
    orbUploading.value = false;
  }
}
function resetOrbImage() {
  ui.orbImage = '';
}

/* —— 渠道:列表只读展示,编辑/新建都在弹窗里进行,避免一长列表平铺误触。
   两套独立渠道:'api'=副 API(摘要/总结),'vector'=向量记忆。弹窗按 scope 操作对应列表。 —— */
type ChannelScope = 'api' | 'vector';
// editingId:正在编辑的「已有渠道」id;新建时为 null。仅用于「完成」时定位写回目标。
const editingId = ref<string | null>(null);
const editingScope = ref<ChannelScope>('api');
// 当前 scope 对应的渠道数组(增删/查找都走它)。向量已改扁平端点,只剩副 API 用渠道。
function channelsOf(_scope: ChannelScope): ApiChannel[] {
  return apiSettings.channels;
}
// 编辑用「草稿副本」:v-model 全改在草稿上,只有点「完成」才写回 apiSettings(避免每敲一字就触发存盘)。
// 弹窗开关也以它为准:草稿存在 = 弹窗打开。
const editingChannel = ref<ApiChannel | null>(null);
// 该渠道的组装方式同样是草稿,「完成」时才写回共享的预设模式配置
const editingPresetMode = ref<PresetMode>('independent');
const editingPresetName = ref('');
const editingPresetModeSel = computed<string>({
  get: () => editingPresetMode.value,
  set: v => {
    const next = v as PresetMode;
    editingPresetMode.value = next;
    // 切到预设模式时思考强度回 auto(沿用预设里的),免得渠道原先的 high 等档位悄悄盖掉预设配置
    if (next !== 'independent' && editingChannel.value) editingChannel.value.reasoningEffort = '';
    if (next !== 'independent') refreshStPresetNames();
  },
});
const editingPresetOptions = computed(() => stPresetOptions(editingPresetName.value));
// 深拷贝渠道(纯数据,JSON 即可),切断与 apiSettings 真身的引用
function cloneChannel(ch: ApiChannel): ApiChannel {
  return JSON.parse(JSON.stringify(ch)) as ApiChannel;
}
// 密钥默认隐藏;每次打开/关闭弹窗都复位,避免密钥意外保持明文
const showKey = ref(false);

// 排除参数:内部存 string[],编辑时用逗号分隔的单行文本承载,读/写两向转换。
const excludeParamsText = computed<string>({
  get: () => editingChannel.value?.excludeParams.join(', ') ?? '',
  set: v => {
    const ch = editingChannel.value;
    if (!ch) return;
    ch.excludeParams = v
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  },
});

function addChannel(scope: ChannelScope = 'api') {
  showKey.value = false;
  editingScope.value = scope;
  editingId.value = null; // null = 新建,完成时 push
  editingChannel.value = newChannel(); // 草稿,尚未进 apiSettings
  editingPresetMode.value = 'independent';
  editingPresetName.value = '';
}
function openChannel(id: string, scope: ChannelScope = 'api') {
  const src = channelsOf(scope).find(c => c.id === id);
  if (!src) return;
  showKey.value = false;
  editingScope.value = scope;
  editingId.value = id;
  editingChannel.value = cloneChannel(src); // 编辑草稿副本,不动真身
  // 先刷新(可能清掉已删除的指定预设),再读入草稿
  if (apiSettings.apiPresets.channels[id]) refreshStPresetNames();
  const prefs = apiSettings.apiPresets.channels[id];
  editingPresetMode.value = prefs?.mode ?? 'independent';
  editingPresetName.value = prefs?.presetName ?? '';
}
/** 取消(× / 点遮罩):丢弃草稿,不写回 apiSettings(无论新建还是编辑,改动都作废)。 */
function closeChannel() {
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
/** 完成:把草稿写回 apiSettings —— 新建则 push,编辑则按 id 覆盖。此时才触发存盘。 */
function confirmChannel() {
  const draft = editingChannel.value;
  if (draft) {
    draft.timeoutSec =
      Number.isFinite(draft.timeoutSec) && draft.timeoutSec > 0
        ? Math.floor(draft.timeoutSec)
        : 180;
    const list = channelsOf(editingScope.value);
    if (editingId.value) {
      const idx = list.findIndex(c => c.id === editingId.value);
      if (idx >= 0) list[idx] = draft;
      else list.push(draft); // 编辑期间原渠道被删等异常 → 兜底为新增
    } else {
      list.push(draft);
    }
    if (editingPresetMode.value === 'independent') {
      delete apiSettings.apiPresets.channels[draft.id];
    } else {
      apiSettings.apiPresets.channels[draft.id] = {
        mode: editingPresetMode.value,
        presetName: editingPresetMode.value === 'named-preset' ? editingPresetName.value : '',
      };
    }
  }
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
// 删除渠道前的二次确认:点删除先开确认弹窗,确认后才真正删。
const confirmDeleteOpen = ref(false);
function askRemoveChannel() {
  confirmDeleteOpen.value = true;
}
function confirmRemoveChannel() {
  confirmDeleteOpen.value = false;
  // 删除针对「已有渠道」(editingId);新建草稿尚未入库,等同直接丢弃草稿
  if (editingId.value) removeChannel(editingId.value);
  editingId.value = null;
  editingChannel.value = null;
}
function removeChannel(id: string) {
  const scope = editingScope.value;
  const list = channelsOf(scope);
  const idx = list.findIndex(c => c.id === id);
  if (idx >= 0) list.splice(idx, 1);
  // 清理指派:副 API 清两类摘要指派(向量已改扁平端点,不再走渠道系统)
  if (scope === 'api') {
    if (apiSettings.assignments.summary === id) apiSettings.assignments.summary = '';
    if (apiSettings.assignments.resummary === id) apiSettings.assignments.resummary = '';
    delete apiSettings.apiPresets.channels[id];
  }
}

const testing = ref<Record<string, string>>({});
async function doTest(ch: ApiChannel) {
  testing.value[ch.id] = 'Đang kiểm tra…';
  const r = await testChannel(ch);
  testing.value[ch.id] = r.message;
}

// 各渠道拉取到的模型列表 + 拉取状态
const models = ref<Record<string, string[]>>({});
const loadingModels = ref<Record<string, boolean>>({});
async function pullModels(ch: ApiChannel) {
  loadingModels.value[ch.id] = true;
  testing.value[ch.id] = '';
  try {
    const list = await fetchModels(ch);
    models.value[ch.id] = list;
    if (list.length && !ch.model) ch.model = list[0];
    if (!list.length) testing.value[ch.id] = 'Không trả về mô hình nào';
  } catch (e) {
    testing.value[ch.id] = e instanceof Error ? e.message : String(e);
  } finally {
    loadingModels.value[ch.id] = false;
  }
}

/* —— 模型可搜索下拉(combobox):输入框既是当前值也是过滤词,聚焦弹出过滤列表 —— */
const modelMenuOpen = ref(false);
const modelQuery = ref(''); // 聚焦后用户输入的过滤词;失焦时清空
// 已拉取到的当前渠道模型列表
const modelList = computed<string[]>(() => {
  const id = editingChannel.value?.id;
  return id ? models.value[id] ?? [] : [];
});
// 过滤:有 query 按子串(大小写不敏感)过滤;为空则显示全部。性能上限 200 条,避免超长列表卡顿。
const filteredModels = computed<string[]>(() => {
  const q = modelQuery.value.trim().toLowerCase();
  const list = modelList.value;
  const out = q ? list.filter(m => m.toLowerCase().includes(q)) : list;
  return out.slice(0, 200);
});
function openModelMenu() {
  modelQuery.value = '';
  modelMenuOpen.value = true;
}
function pickModel(m: string) {
  if (editingChannel.value) editingChannel.value.model = m;
  modelMenuOpen.value = false;
  modelQuery.value = '';
}
// 失焦延迟关闭,让 option 的 mousedown/click 先生效
function closeModelMenuSoon() {
  setTimeout(() => {
    modelMenuOpen.value = false;
    modelQuery.value = '';
  }, 150);
}

/* —— 自定义提示词:列表(摘要/总结/破限/时间标签),点开在弹窗里编辑大文本 —— */
type PromptKey = 'summary' | 'resummary' | 'resummary2' | 'jailbreak' | 'timeTag';
interface PromptMeta {
  key: PromptKey;
  label: string;
  hint: string;
  builtin: string;
  macros: PromptMacro[];
}
const PROMPT_METAS: PromptMeta[] = [
  {
    key: 'summary',
    label: 'Prompt tóm tắt',
    hint: 'Chuyển hội thoại của một tầng thành ký ức có cấu trúc (nội dung tóm tắt + thời gian/địa điểm/vật phẩm/kế hoạch).',
    builtin: SUMMARY_PROMPT,
    macros: SUMMARY_MACROS,
  },
  {
    key: 'resummary',
    label: 'Prompt tổng kết',
    hint: 'Nén nhiều tóm tắt tầng thành một tổng kết L1 (tổng kết thường, mặc định 500-800 từ ở mức Chi tiết).',
    builtin: RESUMMARY_PROMPT,
    macros: RESUMMARY_MACROS,
  },
  {
    key: 'resummary2',
    label: 'Prompt tổng kết cấp hai',
    hint: 'Nén nhiều tổng kết thêm một tầng (L1+ → tầng cao hơn). Khoảng số từ động: chi tiết là 40%–50% đầu vào, ngắn gọn là 30%–40%.',
    builtin: RESUMMARY2_PROMPT,
    macros: RESUMMARY2_MACROS,
  },
  {
    key: 'jailbreak',
    label: 'Prompt phá giới hạn',
    hint: 'Được gắn làm system ghim đầu trong yêu cầu tóm tắt/tổng kết, giúp giảm tỉ lệ API phụ từ chối trả lời. Để trống thì dùng mặc định có sẵn.',
    builtin: JAILBREAK_PROMPT,
    macros: [],
  },
  {
    key: 'timeTag',
    label: 'Prompt cố định (nhãn thời gian)',
    hint: 'Chèn vào hội thoại chính, yêu cầu AI xuất nhãn thời gian ở đầu và cuối mỗi đoạn chính văn để làm mốc thời gian cốt truyện (tóm tắt và cốt truyện mới căn theo đó nên không còn loạn nữa). Cần bật công tắc 「Nhãn thời gian trong chính văn」 bên dưới. Để trống thì dùng mặc định có sẵn.',
    builtin: TIME_TAG_PROMPT,
    macros: [],
  },
];

// 正在编辑的提示词;draft 是草稿,点「完成」才写回 apiSettings(取消则丢弃)。
const editingPrompt = ref<PromptMeta | null>(null);
const promptDraft = ref('');
const promptArea = ref<HTMLTextAreaElement | null>(null);

// 该任务是否已自定义(非空即视为已覆盖内置)
function isCustom(key: PromptKey): boolean {
  return apiSettings.prompts[key].trim().length > 0;
}

function openPrompt(meta: PromptMeta) {
  editingPrompt.value = meta;
  // 已自定义→载入用户内容;未自定义→预填内置模板,方便直接在其上改
  promptDraft.value = apiSettings.prompts[meta.key].trim() || meta.builtin;
}
function closePrompt() {
  editingPrompt.value = null;
  promptDraft.value = '';
}
function savePrompt() {
  const meta = editingPrompt.value;
  if (!meta) return;
  // 草稿与内置完全一致→存空串(回落内置),避免把模板冗余存进设置、也便于显示「默认」
  const v = promptDraft.value.trim();
  apiSettings.prompts[meta.key] = v === meta.builtin.trim() ? '' : promptDraft.value;
  closePrompt();
}
// 「恢复默认」:把草稿重置回内置模板(保存后即回落内置)
function resetPrompt() {
  if (editingPrompt.value) promptDraft.value = editingPrompt.value.builtin;
}

/* —— 向量记忆:三个模型角色,embedding 为基准,后两者留空复用它 —— */
type VectorRole = 'embedding' | 'rerank' | 'queryRewrite';
interface VectorRoleMeta {
  key: VectorRole;
  label: string;
}
const VECTOR_ROLES: VectorRoleMeta[] = [
  { key: 'embedding', label: 'Embedding (vectơ hóa, bắt buộc)' },
  { key: 'rerank', label: 'Rerank (sắp xếp lại)' },
  { key: 'queryRewrite', label: 'Viết lại Query' },
];

/* —— 向量端点:每角色直接填 地址/密钥/模型;模型可一键拉取(combobox)。 —— */
const vecShowKey = ref<Record<VectorRole, boolean>>({ embedding: false, rerank: false, queryRewrite: false });
// 三个端点卡片各自折叠,默认全收起,只露标题,需要时再展开。
const vecEpOpen = ref<Record<VectorRole, boolean>>({ embedding: false, rerank: false, queryRewrite: false });
const vecModels = ref<Record<VectorRole, string[]>>({ embedding: [], rerank: [], queryRewrite: [] });
const vecLoadingModels = ref<Record<VectorRole, boolean>>({ embedding: false, rerank: false, queryRewrite: false });
const vecModelMsg = ref<Record<VectorRole, string>>({ embedding: '', rerank: '', queryRewrite: '' });
// combobox:当前展开的角色(null=都收起)+ 过滤词
const vecModelMenuOpen = ref<VectorRole | null>(null);
const vecModelQuery = ref('');

async function pullVecModels(role: VectorRole) {
  // 解析回落后的地址/密钥:rerank/query 留空时自动用 Embedding 的去拉(模型仍写回本角色)
  const ep = resolveVectorModel(role);
  if (!ep.url.trim()) {
    vecModelMsg.value[role] = role === 'embedding' ? 'Hãy điền địa chỉ Embedding trước' : 'Hãy điền địa chỉ của vai trò này hoặc của Embedding trước';
    return;
  }
  vecLoadingModels.value[role] = true;
  vecModelMsg.value[role] = '';
  try {
    const list = await fetchModels({ url: ep.url, key: ep.key, timeoutSec: ep.timeoutSec });
    vecModels.value[role] = list;
    if (list.length && !apiSettings.vector[role].model) apiSettings.vector[role].model = list[0];
    if (!list.length) vecModelMsg.value[role] = 'Không trả về mô hình nào';
  } catch (e) {
    vecModelMsg.value[role] = e instanceof Error ? e.message : String(e);
  } finally {
    vecLoadingModels.value[role] = false;
  }
}
function filteredVecModels(role: VectorRole): string[] {
  const q = vecModelQuery.value.trim().toLowerCase();
  const list = vecModels.value[role] ?? [];
  const out = q ? list.filter(m => m.toLowerCase().includes(q)) : list;
  return out.slice(0, 200);
}
function openVecModelMenu(role: VectorRole) {
  vecModelQuery.value = '';
  vecModelMenuOpen.value = role;
}
function pickVecModel(role: VectorRole, m: string) {
  apiSettings.vector[role].model = m;
  vecModelMenuOpen.value = null;
  vecModelQuery.value = '';
}
function closeVecModelMenuSoon() {
  setTimeout(() => {
    vecModelMenuOpen.value = null;
    vecModelQuery.value = '';
  }, 150);
}

/* —— 向量后端类型:'backend' 柏宝库后端 / 'local' 本地降级;探测一次,展示当前在用哪个。 —— */
const vecBackend = ref<'backend' | 'local' | 'unknown'>('unknown');
async function refreshVecBackend(): Promise<void> {
  try {
    vecBackend.value = await vectorBackendKind();
  } catch {
    vecBackend.value = 'unknown';
  }
}
onMounted(refreshVecBackend);

/* —— 检测更新:版本区块 + 确认弹窗 —— */
const updateConfirmOpen = ref(false);
// 进设置页时静默重查一次(force:绕开「会话只查一次」,让用户每次进设置页都拿最新结论)
onMounted(() => void checkForUpdate(true));
function openUpdateConfirm() {
  if (updateState.available) updateConfirmOpen.value = true;
}
async function confirmUpdate() {
  updateConfirmOpen.value = false;
  const toastr = (globalThis as Record<string, any>).toastr;
  try {
    await performUpdate();
    // performUpdate 成功后会自动刷新页面;走到这里通常是已触发刷新倒计时
    toastr?.success?.('Cập nhật thành công, đang tải lại trang…', 'Bách Bảo Thư');
  } catch (e) {
    toastr?.error?.(`Cập nhật thất bại: ${e instanceof Error ? e.message : String(e)}`, 'Bách Bảo Thư');
  }
}

/* —— 索引维护:手动重建当前聊天向量索引 —— */
const vecIndexing = ref(false);
const vecIndexMsg = ref('');
async function doRebuildIndex() {
  if (vecIndexing.value) return;
  vecIndexing.value = true;
  vecIndexMsg.value = '';
  resetVectorStoreProbe(); // 重测后端,确保索引落到当前真实可用的 store
  try {
    const result = await syncVectorIndex();
    const parts = [
      result.embedded > 0 ? `tạo lại ${result.embedded} vectơ` : '',
      result.payloadUpdated > 0 ? `cập nhật ${result.payloadUpdated} bản toàn văn/thời gian` : '',
    ].filter(Boolean);
    vecIndexMsg.value = parts.length ? `Đã ${parts.join(', ')}.` : 'Không có chỉ mục nào cần cập nhật (đã là mới nhất).';
  } catch (e) {
    vecIndexMsg.value = `Lập chỉ mục thất bại: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    vecIndexing.value = false;
    void refreshVecBackend();
  }
}

// 清空当前聊天向量索引:破坏性操作,点一次先要二次确认,再点才真清。
const vecClearing = ref(false);
const vecClearConfirm = ref(false);
async function doClearIndex() {
  if (vecClearing.value) return;
  if (!vecClearConfirm.value) {
    vecClearConfirm.value = true;
    return;
  }
  vecClearConfirm.value = false;
  vecClearing.value = true;
  vecIndexMsg.value = '';
  try {
    const n = await clearVectorIndex();
    vecIndexMsg.value = `Đã xóa sạch chỉ mục vectơ của cuộc trò chuyện này (xóa ${n} mục). Có thể nhấn 「Dựng lại」 để lập chỉ mục từ đầu.`;
  } catch (e) {
    vecIndexMsg.value = `Xóa sạch thất bại: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    vecClearing.value = false;
    void refreshVecBackend();
  }
}

/* —— 带数据创建新对话 —— */
const carrying = ref(false);
const carryMsg = ref('');
const carryConfirmOpen = ref(false);
// 携带计划:展开面板时实时算(纯读 chat,不缓存,避免切聊天后过期)
const carryPlan = computed<CarryoverPlan>(() => computeCarryoverPlan());
async function runCarryover() {
  carryConfirmOpen.value = false;
  carrying.value = true;
  carryMsg.value = '';
  try {
    const ok = await createNewChatWithCarryover();
    carryMsg.value = ok ? 'Đã tạo cuộc trò chuyện mới.' : 'Chưa tạo xong (xem thông báo để biết chi tiết).';
  } catch (e) {
    carryMsg.value = `Tạo thất bại: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    carrying.value = false;
  }
}

/* —— 从 Horae 迁移 —— */
const migrating = ref(false);
const migrateMsg = ref('');
const migrateConfirmOpen = ref(false);
// 迁移计划:展开面板时实时算(纯读当前 chat 的 horae_meta,不缓存)
const migratePlan = computed<MigrationPlan>(() => computeMigrationPlan());
// 确认文案随「是否覆盖」变化
const migrateConfirmText = computed(() =>
  migratePlan.value.willOverwrite
    ? 'Cuộc trò chuyện hiện tại đã có dữ liệu Bách Bảo Thư, việc di chuyển sẽ ghi đè tóm tắt hiện có và ghi dữ liệu vào từng tầng. Tiếp tục?'
    : 'Sẽ chuyển dữ liệu cũ của Horae trong cuộc trò chuyện này thành ký ức của Bách Bảo Thư. Tiếp tục?',
);
async function runMigrate() {
  migrateConfirmOpen.value = false;
  migrating.value = true;
  migrateMsg.value = '';
  try {
    const ok = await runHoraeMigration();
    migrateMsg.value = ok ? 'Di chuyển xong.' : 'Chưa di chuyển xong (xem thông báo để biết chi tiết).';
  } catch (e) {
    migrateMsg.value = `Di chuyển thất bại: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    migrating.value = false;
  }
}

/* —— 排除角色:勾选的角色名(含重名卡)的聊天里,记忆系统所有功能都不生效。
   按「名字」排除,所以同名卡是一批一起排除。列表很长时易卡,故:① 仅在弹窗打开时取/去重角色名;
   ② 带搜索框过滤;③ 用 v-show + 子串匹配,渲染量随搜索收敛。 —— */
const excludeOpen = ref(false);
const excludeSearch = ref('');

// 弹窗打开时一次性算出去重后的角色名(按名排序),关闭后不再持有,避免常驻大列表。
const charNames = computed<string[]>(() => {
  if (!excludeOpen.value) return [];
  const chars = getContext()?.characters ?? [];
  const seen = new Set<string>();
  for (const c of chars) {
    const n = c?.name?.trim();
    if (n) seen.add(n);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

// 过滤:空搜索显示全部;否则大小写不敏感子串匹配
const filteredCharNames = computed<string[]>(() => {
  const q = excludeSearch.value.trim().toLowerCase();
  if (!q) return charNames.value;
  return charNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExclude() {
  excludeSearch.value = '';
  excludeOpen.value = true;
}
function closeExclude() {
  excludeOpen.value = false;
}
function isExcluded(name: string): boolean {
  return apiSettings.excludedChars.includes(name);
}
function toggleExcluded(name: string) {
  const list = apiSettings.excludedChars;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书:摘要/总结时不带这些整本世界书的条目。复刻排除角色的搜索+勾选弹窗;
   世界书名从 ST 的 getWorldInfoNames()(全部已加载的世界书文件)取。 —— */
const excludeWorldOpen = ref(false);
const excludeWorldSearch = ref('');

// 旧版 ST(如 1.13.5)的 getContext() 没有 getWorldInfoNames,退而从主页面世界书
// 下拉框 #world_editor_select 读选项文本(value="" 是占位项,跳过)。
function readWorldNamesFromDom(): string[] {
  const opts = document.querySelectorAll<HTMLOptionElement>('#world_editor_select option');
  const out: string[] = [];
  for (const o of opts) {
    if (o.value !== '' && o.textContent) out.push(o.textContent);
  }
  return out;
}

// 弹窗打开时一次性取世界书名(去重去空、按名排序);关闭后不持有。
const worldNames = computed<string[]>(() => {
  if (!excludeWorldOpen.value) return [];
  const getNames = getContext()?.getWorldInfoNames;
  const names = getNames ? getNames() : readWorldNamesFromDom();
  const seen = new Set<string>();
  for (const n of names) {
    const t = n?.trim();
    if (t) seen.add(t);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

const filteredWorldNames = computed<string[]>(() => {
  const q = excludeWorldSearch.value.trim().toLowerCase();
  if (!q) return worldNames.value;
  return worldNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExcludeWorld() {
  excludeWorldSearch.value = '';
  excludeWorldOpen.value = true;
}
function closeExcludeWorld() {
  excludeWorldOpen.value = false;
}
function isWorldExcluded(name: string): boolean {
  return apiSettings.excludedWorldNames.includes(name);
}
function toggleWorldExcluded(name: string) {
  const list = apiSettings.excludedWorldNames;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书条目:按条目名(comment)过滤,复刻清洗标签的输入框+chips。
   规则当正则,普通名字即包含匹配;编译失败降级子串。 —— */
const wiPatternDraft = ref('');
function addWiPattern() {
  const pat = wiPatternDraft.value.trim();
  if (!pat) {
    wiPatternDraft.value = '';
    return;
  }
  if (!apiSettings.excludedWorldInfoPatterns.includes(pat)) apiSettings.excludedWorldInfoPatterns.push(pat);
  wiPatternDraft.value = '';
}
function removeWiPattern(pat: string) {
  const idx = apiSettings.excludedWorldInfoPatterns.indexOf(pat);
  if (idx >= 0) apiSettings.excludedWorldInfoPatterns.splice(idx, 1);
}

/* —— 自定义清洗标签:用户填标签名(如 snow),清洗正文时把 <snow>…</snow> 整块删掉 —— */
const stripTagDraft = ref('');
function addStripTag() {
  const tag = sanitizeTagName(stripTagDraft.value);
  if (!tag) {
    stripTagDraft.value = '';
    return;
  }
  if (!apiSettings.customStripTags.includes(tag)) apiSettings.customStripTags.push(tag);
  stripTagDraft.value = '';
}
function removeStripTag(tag: string) {
  const idx = apiSettings.customStripTags.indexOf(tag);
  if (idx >= 0) apiSettings.customStripTags.splice(idx, 1);
}

// 点宏标签 → 插入到文本框光标处(无焦点则追加到末尾)
function insertMacro(token: string) {
  const el = promptArea.value;
  if (!el) {
    promptDraft.value += token;
    return;
  }
  const start = el.selectionStart ?? promptDraft.value.length;
  const end = el.selectionEnd ?? start;
  promptDraft.value = promptDraft.value.slice(0, start) + token + promptDraft.value.slice(end);
  // 等 v-model 回填后把光标移到插入内容之后
  void nextTick(() => {
    el.focus();
    const pos = start + token.length;
    el.setSelectionRange(pos, pos);
  });
}

/* —— 上次召回详情(调试面板):纯只读展示 recallDebug,reactive 自动刷新 —— */
function fmtRecallTime(at: number): string {
  if (!at) return '';
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
// 来源 Q 标签:后端回传 -1(旧后端未支持)时显示占位符
function qLabel(queryIndex: number): string {
  return queryIndex >= 0 ? `Q${queryIndex + 1}` : '—';
}
const TIER_LABEL: Record<'full' | 'brief' | 'drop', string> = { full: 'Toàn văn', brief: 'Tóm tắt', drop: 'Bỏ' };
// 状态语气:决定横幅左侧圆点的配色(成功/警示/失败/进行中)
const recallStatusKind = computed<'ok' | 'warn' | 'fail' | 'pending'>(() => {
  const s = recallDebug.status;
  if (s.includes('thất bại') || s.includes('Thất bại')) return 'fail';
  if (s.includes('Đang chạy')) return 'pending';
  if (s.includes('Chưa truy hồi') || s.includes('không chèn gì')) return 'warn';
  return 'ok';
});
// 分数(0~1)→ 进度条宽度百分比;负分(如未知)按 0 处理
function scorePct(score: number): number {
  return Math.max(0, Math.min(1, score)) * 100;
}

/* —— 获取数据:宏速查 + 公共接口文档导出 —— */
const DATA_MACROS = [
  {
    token: '{{bbsInjectedHistory}}',
    title: 'Cốt truyện chèn thông thường',
    desc: 'Giống hệt phần Bách Bảo Thư chèn thông thường, tự bỏ qua các tóm tắt vẫn gửi toàn văn trong cửa sổ trượt.',
  },
  {
    token: '{{bbsHistory}}',
    title: 'Toàn bộ cốt truyện đã nén',
    desc: 'Trả về toàn bộ tóm tắt và tổng kết hợp lệ của cuộc trò chuyện này, gồm cả các tầng đã có tóm tắt trong cửa sổ trượt.',
  },
  {
    token: '{{bbsVars}}',
    title: 'Toàn bộ biến số',
    desc: 'Trả về JSON rút gọn của cây biến số tùy chỉnh hiện tại.',
  },
  {
    token: '{{bbsVar::đường_dẫn}}',
    title: 'Một biến số',
    desc: 'Đọc biến số theo đường dẫn, ví dụ {{bbsVar::QuanHe.Alice.ThienCam}}. Cần bộ máy macro phiên bản mới.',
  },
] as const;

async function copyDataMacro(token: string) {
  try {
    await navigator.clipboard.writeText(token);
    toast(`Đã sao chép ${token}`, 'success');
  } catch {
    toast('Sao chép thất bại, hãy tự bôi đen phần macro để chép', 'error');
  }
}

function exportPublicApiDocument() {
  const anchor = document.createElement('a');
  anchor.href = versionedAssetUrl('../PUBLIC_API.md', import.meta.url);
  anchor.download = 'ST-BaiBai-Book-PUBLIC_API.md';
  anchor.click();
  toast('Đã xuất tài liệu giao diện công khai', 'success');
}
</script>

<template>
  <section class="bbs-page">
    <!-- 标题行右端显示版本号;有更新时旁边出现「更新」按钮。 -->
    <div class="bbs-page-head">
      <h2 class="bbs-title bbs-title-sub">Cài đặt</h2>
      <div class="bbs-ver-row">
        <button
          class="bbs-ver"
          type="button"
          :disabled="updateState.checking"
          :title="updateState.checking ? 'Đang kiểm tra cập nhật' : 'Nhấn để kiểm tra cập nhật'"
          @click="checkForUpdate(true)"
        >
          v{{ updateState.current || '—' }}
        </button>
        <button
          v-if="updateState.available"
          class="bbs-btn bbs-btn-primary bbs-btn-sm"
          type="button"
          :disabled="updateState.updating"
          :title="`Cập nhật lên v${updateState.latest}`"
          @click="openUpdateConfirm"
        >
          {{ updateState.updating ? 'Đang cập nhật…' : 'Cập nhật' }}
        </button>
      </div>
    </div>
    <hr class="bbs-rule" />

    <!-- 总开关:整个插件的主控,关闭即停止注入/摘要/总结/隐藏(已有数据保留)。
         单独抬出在折叠区之上,作为这页最显眼的一处决策。 -->
    <div class="bbs-master" :class="{ 'is-off': !apiSettings.enabled }">
      <span class="bbs-master-spine" aria-hidden="true"></span>
      <div class="bbs-master-text">
        <span class="bbs-master-title">Bách Bảo Thư · Bộ máy ký ức</span>
      </div>
      <button
        type="button"
        role="switch"
        class="bbs-toggle"
        :class="{ 'is-on': apiSettings.enabled }"
        :aria-checked="apiSettings.enabled"
        :title="apiSettings.enabled ? 'Nhấn để tắt' : 'Nhấn để bật'"
        @click="apiSettings.enabled = !apiSettings.enabled"
      >
        <span class="bbs-toggle-knob"></span>
      </button>
    </div>

    <div class="bbs-sections">
      <!-- 基本设置 -->
      <Collapsible title="Cài đặt cơ bản" :open="false">
        <div class="bbs-field">
          <div class="bbs-field-head">
            <span class="bbs-field-label">Giao diện</span>
          </div>
          <div class="bbs-segmented bbs-segmented-wrap">
            <button
              v-for="t in THEMES"
              :key="t.value"
              type="button"
              class="bbs-seg"
              :class="{ 'is-on': ui.theme === t.value }"
              @click="ui.theme = t.value"
            >
              <Icon :name="t.icon" />
              {{ t.label }}
            </button>
          </div>
        </div>

        <div class="bbs-field">
          <div class="bbs-field-head">
            <span class="bbs-field-label">Vị trí thanh điều hướng</span>
          </div>
          <div class="bbs-segmented">
            <button
              v-for="n in navOptions"
              :key="n.value"
              type="button"
              class="bbs-seg"
              :class="{ 'is-on': ui.navPosition === n.value }"
              @click="ui.navPosition = n.value"
            >
              {{ n.label }}
            </button>
          </div>
        </div>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Trên di động, nhấn nút điều hướng của trang hiện tại để đóng cửa sổ</span>
          <input v-model="ui.navTapClose" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Trên di động, nhấn thêm một lần vào nút điều hướng của trang đang mở là đóng cả cửa sổ, khỏi phải với tới dấu × ở góc trên bên phải. Sợ bấm nhầm thì tắt đi.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Hiện nút trên thanh trên cùng của ST</span>
          <input v-model="ui.showTopBar" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Thêm một nút mở nhanh Bách Bảo Thư vào thanh điều hướng trên cùng của SillyTavern (bên trái phần quản lý thiết lập người dùng), khỏi phải nhấn cây đũa phép ở góc dưới bên trái mỗi lần. Lối vào bằng đũa phép ở góc dưới bên trái vẫn giữ nguyên.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Hiện nút phía trên ô chat</span>
          <input v-model="ui.showQuickReply" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Thêm một nút 「Bách Bảo Thư」 phía trên ô nhập (cùng vị trí với Quick Reply), giao diện ăn theo theme của SillyTavern.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Bật bảng điều khiển theo tầng</span>
          <input v-model="ui.showFloorPanel" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Thêm một bảng nhỏ bên dưới mỗi tầng AI: xem tóm tắt và biến động dữ liệu của tầng đó, và đánh dấu 「ngoại truyện」 chỉ bằng một nhấn. Tầng được đánh dấu ngoại truyện sẽ bị hệ thống ký ức bỏ qua hoàn toàn (không tóm tắt, không tổng kết, không chèn), hợp cho các đoạn ngoại truyện/tiểu phẩm; bỏ đánh dấu là khôi phục lại.</p>

        <!-- 屏幕悬浮球:配置项多,收进可收缩小分组 -->
        <Collapsible title="Nút nổi trên màn hình" :open="false">
          <label class="bbs-switch-row">
            <span class="bbs-field-label">Hiện nút nổi trên màn hình</span>
            <input v-model="ui.showOrb" type="checkbox" class="bbs-checkbox" />
          </label>
          <p class="bbs-field-hint">Treo một nút nổi kéo được ở rìa màn hình, nhấn vào là mở Bách Bảo Thư. Kéo vào giữa thì nó nổi thường trực, kéo lại gần rìa trái/phải thì tự hít vào cạnh.</p>

          <!-- 形状:仅开启时可配 -->
          <div v-if="ui.showOrb" class="bbs-field">
            <div class="bbs-field-head">
              <span class="bbs-field-label">Hình dạng</span>
            </div>
            <div class="bbs-segmented">
              <button
                v-for="s in ORB_SHAPES"
                :key="s.value"
                type="button"
                class="bbs-seg"
                :class="{ 'is-on': ui.orbShape === s.value }"
                @click="ui.orbShape = s.value"
              >
                {{ s.label }}
              </button>
            </div>
          </div>

          <!-- 静止透明度:仅开启时可配 -->
          <div v-if="ui.showOrb" class="bbs-field">
            <div class="bbs-field-head">
              <span class="bbs-field-label">Độ mờ khi đứng yên</span>
              <span class="bbs-field-value">{{ ui.orbOpacity }}%</span>
            </div>
            <input v-model.number="ui.orbOpacity" type="range" min="20" max="100" step="1" class="bbs-range" />
            <p class="bbs-field-hint">Độ đục của nút nổi khi đứng yên; khi rê chuột lên hoặc đang kéo thì luôn hiện rõ hoàn toàn.</p>
          </div>

          <!-- 大小:仅开启时可配 -->
          <div v-if="ui.showOrb" class="bbs-field">
            <div class="bbs-field-head">
              <span class="bbs-field-label">Kích thước</span>
              <span class="bbs-field-value">{{ ui.orbSize }}px</span>
            </div>
            <input v-model.number="ui.orbSize" type="range" min="32" max="80" step="1" class="bbs-range" />
          </div>

          <!-- 图标:仅开启时可配 -->
          <div v-if="ui.showOrb" class="bbs-orb-config">
            <div class="bbs-orb-preview" :class="[`shape-${ui.orbShape}`, { 'has-image': !!ui.orbImage }]">
              <img v-if="ui.orbImage" :src="ui.orbImage" alt="Xem trước biểu tượng nút nổi" />
              <Icon v-else name="bookmark" />
            </div>
            <div class="bbs-orb-config-actions">
              <button type="button" class="bbs-btn bbs-btn-sm bbs-btn-primary" :disabled="orbUploading" @click="pickOrbImage">
                {{ orbUploading ? 'Đang tải lên…' : ui.orbImage ? 'Đổi biểu tượng' : 'Tải biểu tượng lên' }}
              </button>
              <button v-if="ui.orbImage" type="button" class="bbs-btn bbs-btn-sm" @click="resetOrbImage">Khôi phục mặc định</button>
            </div>
            <input ref="orbFileInput" type="file" accept="image/*" hidden @change="onOrbFileChange" />
          </div>
          <p v-if="ui.showOrb" class="bbs-field-hint">Hỗ trợ ảnh tĩnh và ảnh động GIF (GIF giữ được hoạt ảnh, ≤2MB). Biểu tượng được tải lên máy chủ SillyTavern nên đồng bộ giữa các thiết bị; để trống thì dùng biểu tượng bookmark mặc định.</p>
        </Collapsible>
      </Collapsible>

      <!-- 副 API -->
      <Collapsible title="API phụ" :open="false">
        <!-- 任务指派 -->
        <div class="bbs-field bbs-assign">
          <div class="bbs-assign-row">
            <span class="bbs-field-label">Tóm tắt dùng</span>
            <BbsSelect v-model="apiSettings.assignments.summary" :options="channelOptions" class="bbs-assign-select" aria-label="Kênh dùng cho tóm tắt" />
          </div>
          <div class="bbs-assign-row">
            <span class="bbs-field-label">Tổng kết dùng</span>
            <BbsSelect v-model="apiSettings.assignments.resummary" :options="channelOptions" class="bbs-assign-select" aria-label="Kênh dùng cho tổng kết" />
          </div>
          <!-- 主 API 的组装方式跟在指派下面;副渠道的在各自编辑窗口里设 -->
          <template v-if="anyTaskOnMainApi">
            <div class="bbs-assign-row">
              <span class="bbs-field-label">Prompt API chính</span>
              <BbsSelect v-model="mainPresetModeSel" :options="PRESET_MODE_OPTIONS" class="bbs-assign-select" aria-label="Cách ghép prompt cho API chính" />
            </div>
            <div v-if="apiSettings.apiPresets.mainApi.mode === 'named-preset'" class="bbs-assign-row">
              <span class="bbs-field-label">Preset chỉ định</span>
              <BbsSelect v-model="mainPresetNameSel" :options="mainPresetOptions" class="bbs-assign-select" aria-label="Preset ST mà API chính dùng" />
            </div>
          </template>
        </div>
        <p v-if="anyTaskOnMainApi && apiSettings.apiPresets.mainApi.mode !== 'independent'" class="bbs-field-hint">
          Mượn preset của ST để ghép yêu cầu chỉnh lý ký ức (cần Tavern Helper; dùng chung thiết lập này với Bách Bảo Hội). Phá giới hạn, thẻ nhân vật, persona và World Info có sẵn trong preset vẫn có hiệu lực như thường; phá giới hạn và quy tắc loại trừ World Info của plugin này khi đó sẽ không dùng nữa.
        </p>
        <p
          v-if="presetHelperMissing && anyTaskOnMainApi && apiSettings.apiPresets.mainApi.mode !== 'independent'"
          class="bbs-field-hint bbs-text-danger"
        >
          Không phát hiện Tavern Helper, tóm tắt ở chế độ preset sẽ thất bại
        </p>
        <p class="bbs-field-hint">Khuyên dùng DeepSeek hoặc Doubao, không khuyên dùng Gemini (lớp kiểm duyệt quá dày)</p>

        <hr class="bbs-rule" />

        <!-- 渠道:顶部添加按钮 + 紧凑只读列表(点行进弹窗编辑),不再一长列表单平铺 -->
        <div class="bbs-channel-bar">
          <span class="bbs-field-label">Kênh</span>
          <button class="bbs-btn bbs-btn-primary bbs-btn-sm" type="button" @click="addChannel('api')">
            <Icon name="plus" /> Thêm kênh
          </button>
        </div>

        <ul v-if="apiSettings.channels.length" class="bbs-channel-list">
          <li v-for="ch in apiSettings.channels" :key="ch.id" class="bbs-channel-item">
            <button class="bbs-channel-open" type="button" @click="openChannel(ch.id)">
              <span class="bbs-channel-item-name">{{ ch.name || 'Kênh chưa đặt tên' }}</span>
              <span class="bbs-channel-item-model">{{ ch.model || 'Chưa đặt mô hình' }}</span>
            </button>
          </li>
        </ul>
        <p v-else class="bbs-field-hint">Chưa có kênh nào. Nhấn 「Thêm kênh」 để cấu hình API dùng cho tóm tắt/tổng kết.</p>
      </Collapsible>

      <!-- 摘要设置 -->
      <Collapsible title="Cài đặt tóm tắt" :open="false">
        <label class="bbs-switch-row">
          <span class="bbs-field-label">Bật tự động tóm tắt</span>
          <input v-model="apiSettings.autoSummaryEnabled" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Bật lên thì tự động tóm tắt và ẩn các tầng cũ, đồng thời bật nhãn thời gian trong chính văn (mốc thời gian cốt truyện).</p>
        <label class="bbs-switch-row">
          <span class="bbs-field-label">Chặn gửi khi còn tầng chưa tóm tắt</span>
          <input v-model="apiSettings.backlogBlockEnabled" type="checkbox" class="bbs-checkbox" :disabled="!apiSettings.autoSummaryEnabled" />
        </label>
        <p class="bbs-field-hint">Tắt (mặc định): vẫn chat bình thường, các tầng bỏ sót được bổ sung dần ở nền, mỗi lượt tối đa 2 tầng; tầng chưa tóm tắt vẫn gửi nguyên văn. Bật: phải bổ sung đủ tóm tắt mới gửi tiếp được, dữ liệu vật phẩm/kế hoạch luôn khớp cốt truyện hơn.</p>
        <label class="bbs-switch-row">
          <span class="bbs-field-label">Cho script/extension khác can thiệp yêu cầu tóm tắt</span>
          <input v-model="apiSettings.externalHooksEnabled" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Bật nếu bạn dùng script chèn prompt hoặc chống cắt/chống chặn và muốn nó tác động cả lên tóm tắt, tổng kết như với chính văn. Nếu bật lên mà tóm tắt bị lỗi JSON, chậm hẳn hoặc trả về rỗng thì tắt đi.</p>
        <div class="bbs-num-row">
          <span class="bbs-field-label">Mức số từ</span>
          <BbsSelect v-model="apiSettings.verbosity" :options="VERBOSITY_OPTIONS" class="bbs-select-narrow" aria-label="Mức số từ" />
        </div>
        <p class="bbs-field-hint">Chỉnh số từ mục tiêu của tóm tắt/tổng kết/tổng kết cấp hai chỉ bằng một nhấn. Chi tiết = đầy đủ thông tin (tóm tắt 300-500 từ, tối đa 600; tổng kết 500-800 từ); Ngắn gọn = tiết kiệm token (tóm tắt 150-250 từ, tối đa 300; tổng kết 300-500 từ). Chỉ ảnh hưởng tới prompt có sẵn, không ảnh hưởng mẫu tùy chỉnh.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Số tin nhắn AI gần nhất giữ lại</span>
          <input v-model.number="apiSettings.keepRecent" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Giữ bao nhiêu tin nhắn AI gửi nguyên toàn văn; phần vượt quá sẽ tự động bị ẩn và gửi tóm tắt thay thế.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Số tin nhắn AI mỗi lần tổng kết</span>
          <input v-model.number="apiSettings.leafBatchThreshold" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Mỗi lần tổng kết bao nhiêu tóm tắt, không tính các tầng của người dùng; 0 là tắt tổng kết tự động.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Số tóm tắt giữ lại khi tổng kết</span>
          <input v-model.number="apiSettings.leafKeepRecent" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Khi tổng kết thì chừa lại bấy nhiêu tóm tắt ở cuối không nén, để vùng bị ẩn luôn còn một đoạn chi tiết, tránh hụt thông tin đột ngột sau khi tổng kết. Ví dụ: mỗi lần tổng kết 12, ô này điền 3, thì phải gom đủ 15 mới tổng kết, nén 12 mục cũ nhất, giữ lại 3 tóm tắt mới nhất. Điền 0 là gom đủ thì nén hết (cách cũ), mặc định 3.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Tổng kết cấp hai</span>
          <input v-model.number="apiSettings.resummaryThreshold" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Đạt bao nhiêu tổng kết L1 thì nén thành một L2; 0 là tắt. Mặc định 7.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Tổng kết tầng cao</span>
          <input v-model.number="apiSettings.higherResummaryThreshold" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Đạt bao nhiêu tổng kết từ L2 trở lên thì nén thêm một tầng. Nội dung tầng cao dài hơn nên khuyên đặt ngưỡng nhỏ; 0 là tắt, mặc định 3.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Kèm theo kế hoạch vừa hoàn tất</span>
          <input v-model.number="apiSettings.recentResolvedPlansCount" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Kèm 「kế hoạch/huyền niệm đã hoàn tất」 vào ảnh chụp trạng thái để nhắc AI đừng coi việc vừa khép lại là còn dang dở rồi đẩy tiếp hay ghi lặp; cả phần chèn cho mô hình chính lẫn API phụ tóm tắt đều được kèm. Kế hoạch và huyền niệm mỗi loại lấy bấy nhiêu mục gần nhất (ví dụ điền 5 = tối đa 5 kế hoạch + 5 huyền niệm). 0 là không kèm, mặc định 5.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Số lần thử lại khi thất bại</span>
          <input v-model.number="apiSettings.summaryMaxRetries" class="bbs-input bbs-num" type="number" min="0" />
        </label>
        <p class="bbs-field-hint">Khi yêu cầu tóm tắt/tổng kết thất bại (báo lỗi hoặc nội dung trả về không phân tích được) thì thử lại thêm tối đa mấy lần; 0 là không thử lại. Mặc định 1.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Bổ sung hàng loạt · số ký tự mỗi lô</span>
          <input v-model.number="apiSettings.batchMaxChars" class="bbs-input bbs-num" type="number" min="500" step="500" />
        </label>
        <p class="bbs-field-hint">Khi bổ sung tóm tắt hàng loạt, mỗi yêu cầu gom tối đa bấy nhiêu ký tự chính văn (sau khi làm sạch) thì cắt sang lô mới. Càng lớn càng tiết kiệm token và càng nhanh, nhưng lớn quá thì AI mất tập trung, chất lượng giảm. Mặc định 30000.</p>
        <label class="bbs-num-row">
          <span class="bbs-field-label">Bổ sung hàng loạt · số tầng tối đa mỗi lô</span>
          <input v-model.number="apiSettings.batchMaxFloors" class="bbs-input bbs-num" type="number" min="1" />
        </label>
        <p class="bbs-field-hint">Khi số ký tự chưa chạm ngưỡng mà số tầng đã tới mức này thì vẫn cắt lô, coi như phương án dự phòng. Mặc định 10.</p>
      </Collapsible>

      <!-- 注入设置 -->
      <Collapsible title="Cài đặt chèn ký ức" :open="false">
        <p class="bbs-field-hint">Chọn những khối trạng thái nào được chèn vào hội thoại chính (yêu cầu sinh chính văn). Các công tắc này <strong>chỉ ảnh hưởng tới thứ mô hình chính nhìn thấy</strong>: API phụ dùng để tóm tắt vẫn luôn thấy toàn bộ trạng thái và ghi chép như thường, tắt mục nào cũng không gây ghi lặp. Thời gian/địa điểm, kế hoạch/huyền niệm và biến số tùy chỉnh luôn thường trực, không bật tắt ở đây.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Chỉ chèn tóm tắt cốt truyện</span>
          <input v-model="apiSettings.summaryOnlyMode" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Dùng để tương thích với hệ thống biến số sẵn có của thẻ nhân vật. Bật lên thì vẫn phân tích, lưu và hiển thị vật phẩm, nhân vật, bối cảnh, kế hoạch và biến số trong Bách Bảo Thư, nhưng không chèn trạng thái hiện tại vào mô hình chính nữa (các công tắc bên dưới cũng theo đó mà mất tác dụng), đồng thời không ghi chú thích biến động vật phẩm/biến số vào chính văn của các tầng sau. Chú thích ở những tầng đã có sẽ không bị dọn đi; chức năng 「Đi tới」 ở trang Bối cảnh không bị ảnh hưởng.</p>

        <hr class="bbs-rule" />

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Cục diện trước mắt</span>
          <input v-model="apiSettings.injection.sceneFocus" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode" />
        </label>
        <p class="bbs-field-hint">Thẻ cục diện tương tác hiện tại: cục diện, người có mặt, tiêu điểm hiện tại, sức căng tương tác và việc sắp xảy ra, giúp nối liền màn diễn đang diễn ra.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Hồ sơ đời sống</span>
          <input v-model="apiSettings.injection.lifeDetails" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode" />
        </label>
        <p class="bbs-field-hint">Điều khiển việc chèn hồ sơ đời sống của nhân vật chính và nhân vật trọng yếu. Việc ghi chép luôn bật (AI vẫn tích lũy hồ sơ như thường, có thể quản lý ở trang Nhân vật); tắt đi chỉ là không gửi cho mô hình chính nữa, bật lại là khôi phục việc chèn.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Thông tin nhân vật chính</span>
          <input v-model="apiSettings.injection.protagonist" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode" />
        </label>
        <p class="bbs-field-hint">Trạng thái hiện tại của nhân vật chính: giới tính, tuổi, thân phận, ngoại hình, trang phục, trạng thái. Tự đủ, không phụ thuộc thông tin bối cảnh.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Thông tin bối cảnh</span>
          <input v-model="apiSettings.injection.scenes" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode" />
        </label>
        <p class="bbs-field-hint">Địa điểm hiện tại cùng chuỗi cấp trên (chi tiết) + các địa điểm đã biết khác (chỉ tên). <strong>Việc xác định có mặt/với tới được của danh sách NPC và thông tin vật phẩm đều dựa vào cây bối cảnh, nên tắt mục này thì hai mục kia cũng không được chèn.</strong></p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Danh sách NPC</span>
          <input v-model="apiSettings.injection.npcs" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode || !apiSettings.injection.scenes" />
        </label>
        <p class="bbs-field-hint">Nhân vật có mặt thì gửi đầy đủ, cùng khu vực thì gửi rút gọn, không có mặt thì chỉ gửi tên và thân phận; phụ thuộc thông tin bối cảnh.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Ước tính thiện cảm của nhân vật</span>
          <input v-model="apiSettings.injection.npcAffinity" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode || !apiSettings.injection.npcs" />
        </label>
        <p class="bbs-field-hint">Ước tính thiện cảm năm mức trong danh sách NPC (thiện cảm nội tâm / thái độ bên ngoài / ghi chú). Việc ghi chép và hiển thị ở trang Nhân vật luôn bật; tắt đi thì danh sách vẫn gửi, chỉ là không kèm thiện cảm — hợp khi thẻ nhân vật đã có hệ thống thiện cảm riêng, không muốn chạy song song hai hệ thống.</p>

        <!-- 不随「仅注入摘要」禁用:此开关同时管记录 -->
        <label class="bbs-switch-row">
          <span class="bbs-field-label">Hiểu biết của nhân vật về nhân vật chính</span>
          <input v-model="apiSettings.injection.knowledge" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">Ghi lại những điều mỗi nhân vật biết (hoặc tưởng là biết) về nhân vật chính, gửi kèm cho nhân vật trọng yếu và nhân vật có mặt; chuyện riêng chưa từng ghi, cốt truyện cũng chưa nói tới (thân thế, trải nghiệm, bí mật, sở thích, tên) thì mặc định nhân vật đó không biết, tránh việc nhân vật dựa vào thiết lập / World Info mà biết tuốt về nhân vật chính. Thẻ của nhân vật có ghi chép sẽ hiện hai mục gần nhất, nhấn vào hoặc nhấn nút bóng đèn để xem và sửa. Tắt đi thì không ghi cũng không gửi nữa, danh sách đã có vẫn được giữ. Mục này độc lập với 「Danh sách NPC」: khi chỉ tắt danh sách, phần này vẫn mang theo tên của nhân vật trọng yếu / nhân vật có mặt.</p>

        <label class="bbs-switch-row">
          <span class="bbs-field-label">Thông tin vật phẩm</span>
          <input v-model="apiSettings.injection.items" type="checkbox" class="bbs-checkbox" :disabled="apiSettings.summaryOnlyMode || !apiSettings.injection.scenes" />
        </label>
        <p class="bbs-field-hint">Vật phẩm mang theo người hoặc với tới được thì gửi đầy đủ, vật gửi ở nơi khác chỉ gửi tên và số lượng; phụ thuộc thông tin bối cảnh.</p>
      </Collapsible>

      <!-- 排除角色 -->
      <Collapsible title="Loại trừ nhân vật" :open="false">
        <p class="bbs-field-hint">Trong các cuộc trò chuyện thuộc về những tên nhân vật được đánh dấu (kể cả các thẻ trùng tên), mọi chức năng của Bách Bảo Thư đều không hoạt động — không tóm tắt, không ẩn, không chèn, không chặn. Hợp với những nhân vật mang tính công cụ, không cần ký ức.</p>
        <div class="bbs-channel-bar">
          <span class="bbs-field-label">
            Đã loại trừ {{ apiSettings.excludedChars.length }}
          </span>
          <button class="bbs-btn bbs-btn-primary bbs-btn-sm" type="button" @click="openExclude">
            <Icon name="edit" /> Sửa danh sách
          </button>
        </div>
        <ul v-if="apiSettings.excludedChars.length" class="bbs-exclude-chips">
          <li v-for="name in apiSettings.excludedChars" :key="name" class="bbs-exclude-chip">
            <span class="bbs-exclude-chip-name">{{ name }}</span>
            <button class="bbs-exclude-chip-x" type="button" title="Bỏ khỏi danh sách" @click="toggleExcluded(name)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbs-field-hint">Danh sách trống, mọi nhân vật đều bật hệ thống ký ức.</p>
      </Collapsible>

      <!-- 排除世界书内容 -->
      <Collapsible title="Loại trừ nội dung World Info" :open="false">
        <p class="bbs-field-hint">
          Khi tóm tắt / tổng kết, World Info sẽ được kích hoạt làm tài liệu tham khảo. Ở đây bạn có thể loại bỏ những mục vô ích với ký ức cốt truyện — như sách kiến thức bổ sung gắn toàn cục,
          các mục giải thích luật lệ... vừa tiết kiệm token vừa tránh gây nhiễu. Chỉ ảnh hưởng tới API phụ dùng để tóm tắt, không đụng tới World Info trong hội thoại chính của bạn.
        </p>

        <!-- 渲染世界书模板:配合「提示词模板(ST-Prompt-Template)」等插件 -->
        <label class="bbs-switch-row">
          <span class="bbs-field-label">Kết xuất mẫu World Info</span>
          <input v-model="apiSettings.renderWorldInfoTemplates" type="checkbox" class="bbs-checkbox" />
        </label>
        <p class="bbs-field-hint">
          Bật lên sẽ tương thích với các mục World Info dùng mẫu prompt (ejs)
        </p>

        <hr class="bbs-rule" />

        <!-- 整本排除:复刻排除角色的搜索+勾选弹窗 -->
        <div class="bbs-channel-bar">
          <span class="bbs-field-label">Loại trừ cả quyển · đã chọn {{ apiSettings.excludedWorldNames.length }}</span>
          <button class="bbs-btn bbs-btn-primary bbs-btn-sm" type="button" @click="openExcludeWorld">
            <Icon name="edit" /> Sửa danh sách
          </button>
        </div>
        <ul v-if="apiSettings.excludedWorldNames.length" class="bbs-exclude-chips">
          <li v-for="name in apiSettings.excludedWorldNames" :key="name" class="bbs-exclude-chip">
            <span class="bbs-exclude-chip-name">{{ name }}</span>
            <button class="bbs-exclude-chip-x" type="button" title="Bỏ khỏi danh sách" @click="toggleWorldExcluded(name)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbs-field-hint">Chưa loại trừ World Info nào, mọi mục được kích hoạt đều vào phần tham khảo khi tóm tắt.</p>

        <hr class="bbs-rule" />

        <!-- 按条目名过滤:复刻清洗标签的输入框 + chips -->
        <div class="bbs-field-head">
          <span class="bbs-field-label">Lọc theo tên mục</span>
        </div>
        <p class="bbs-field-hint">
          Điền tên ghi chú của mục (comment) là khớp theo kiểu <strong>chứa</strong> (không phân biệt hoa thường) — ví dụ điền <code>bổ sung</code> sẽ trúng 「thiết lập bổ sung」.
          Cũng hỗ trợ biểu thức chính quy: <code>^luật</code> nghĩa là bắt đầu bằng 「luật」. Áp dụng cho các World Info chưa bị loại trừ cả quyển ở trên.
          Mặc định có sẵn một mục <code>\[mvu[\s\S]*?\]</code> để lọc các mục cơ chế của khung biến số MVU; không cần thì xóa đi.
        </p>
        <div class="bbs-striptag-bar">
          <input
            v-model="wiPatternDraft"
            class="bbs-input"
            type="text"
            placeholder="Tên mục hoặc regex, ví dụ: bổ sung hoặc ^luật"
            @keydown.enter.prevent="addWiPattern"
          />
          <button class="bbs-btn bbs-btn-primary bbs-btn-sm" type="button" @click="addWiPattern">
            <Icon name="plus" /> Thêm
          </button>
        </div>
        <ul v-if="apiSettings.excludedWorldInfoPatterns.length" class="bbs-exclude-chips">
          <li v-for="pat in apiSettings.excludedWorldInfoPatterns" :key="pat" class="bbs-exclude-chip">
            <span class="bbs-exclude-chip-name">{{ pat }}</span>
            <button class="bbs-exclude-chip-x" type="button" title="Gỡ bỏ" @click="removeWiPattern(pat)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbs-field-hint">Chưa có quy tắc tên mục nào.</p>
      </Collapsible>

      <!-- 自定义清洗标签 -->
      <Collapsible title="Nhãn cần làm sạch tùy chỉnh" :open="false">
        <p class="bbs-field-hint">
          Nếu trong chính văn có lẫn các khối định dạng do plugin/World Info khác ghi vào (ví dụ thanh trạng thái <code>&lt;snow&gt;…&lt;/snow&gt;</code>),
          bạn có thể điền tên nhãn vào đây (chỉ điền <code>snow</code>, không kèm dấu ngoặc nhọn); khi tóm tắt, lập chỉ mục vectơ và truy hồi sẽ xóa cả khối lẫn nội dung bên trong.
          Sửa xong là có hiệu lực ngay với **truy hồi** (kho vectơ lưu nguyên văn, lúc truy hồi mới làm sạch), không cần dựng lại chỉ mục.
        </p>
        <div class="bbs-striptag-bar">
          <input
            v-model="stripTagDraft"
            class="bbs-input"
            type="text"
            placeholder="Tên nhãn, ví dụ snow"
            @keydown.enter.prevent="addStripTag"
          />
          <button class="bbs-btn bbs-btn-primary bbs-btn-sm" type="button" @click="addStripTag">
            <Icon name="plus" /> Thêm
          </button>
        </div>
        <ul v-if="apiSettings.customStripTags.length" class="bbs-exclude-chips">
          <li v-for="tag in apiSettings.customStripTags" :key="tag" class="bbs-exclude-chip">
            <span class="bbs-exclude-chip-name">&lt;{{ tag }}&gt;</span>
            <button class="bbs-exclude-chip-x" type="button" title="Gỡ bỏ" @click="removeStripTag(tag)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbs-field-hint">Chưa có nhãn tùy chỉnh nào. Chỉ phần làm sạch có sẵn (chuỗi suy nghĩ, chú thích, chú thích vật phẩm...) hoạt động.</p>
      </Collapsible>

      <!-- 自定义提示词 -->
      <Collapsible title="Prompt tùy chỉnh" :open="false">
        <ul class="bbs-prompt-list">
          <li v-for="m in PROMPT_METAS" :key="m.key" class="bbs-prompt-item">
            <button class="bbs-prompt-open" type="button" @click="openPrompt(m)">
              <span class="bbs-prompt-name">{{ m.label }}</span>
              <span class="bbs-prompt-state" :class="{ 'is-custom': isCustom(m.key) }">
                {{ isCustom(m.key) ? 'Đã tùy chỉnh' : 'Mặc định' }}
              </span>
              <Icon name="edit" class="bbs-prompt-edit" />
            </button>
          </li>
        </ul>
      </Collapsible>

      <!-- 向量记忆 -->
      <Collapsible title="Ký ức vectơ" :open="false">
        <label class="bbs-switch-row bbs-vec-enable">
          <span class="bbs-field-label">Bật ký ức vectơ</span>
          <input v-model="apiSettings.vector.enabled" type="checkbox" class="bbs-checkbox" />
        </label>

        <hr class="bbs-rule bbs-vec-enable-rule" />

        <!-- 三个端点:Embedding 必填;Rerank/Query 地址留空 = 整体复用 Embedding。
             卡片自身可折叠(点标题栏),无额外外框;副标显当前模型,收起也看得出配没配。 -->
        <div
          v-for="role in VECTOR_ROLES"
          :key="role.key"
          class="bbs-vec-ep"
          :class="{ 'is-disabled': !apiSettings.vector.enabled, 'is-collapsed': !vecEpOpen[role.key] }"
        >
          <button
            type="button"
            class="bbs-vec-head bbs-vec-toggle"
            :aria-expanded="vecEpOpen[role.key]"
            @click="vecEpOpen[role.key] = !vecEpOpen[role.key]"
          >
            <span class="bbs-field-label">{{ role.label }}</span>
            <Icon name="chevron" class="bbs-vec-chevron" />
          </button>

          <div class="bbs-vec-ep-outer">
            <div class="bbs-vec-ep-inner">
          <div class="bbs-vec-ep-body">
          <p v-if="role.key !== 'embedding'" class="bbs-field-hint">Để trống địa chỉ / khóa thì dùng lại của Embedding; riêng mô hình vẫn phải điền cho từng vai trò.</p>

          <label class="bbs-modal-field">
            <span class="bbs-modal-label">Địa chỉ API</span>
            <input
              v-model="apiSettings.vector[role.key].url"
              class="bbs-input"
              :placeholder="role.key === 'embedding' ? 'Ví dụ https://api.openai.com/v1' : 'Để trống = dùng lại địa chỉ của Embedding'"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>

          <label class="bbs-modal-field">
            <span class="bbs-modal-label">Khóa API</span>
            <div class="bbs-model-row">
              <input
                v-model="apiSettings.vector[role.key].key"
                class="bbs-input"
                :type="vecShowKey[role.key] ? 'text' : 'password'"
                :placeholder="role.key === 'embedding' ? 'Khóa API' : 'Để trống = dùng lại khóa của Embedding'"
                :disabled="!apiSettings.vector.enabled"
              />
              <button
                class="bbs-icon-mini"
                type="button"
                :title="vecShowKey[role.key] ? 'Ẩn khóa' : 'Hiện khóa'"
                @click="vecShowKey[role.key] = !vecShowKey[role.key]"
              >
                <Icon :name="vecShowKey[role.key] ? 'eye-off' : 'eye'" />
              </button>
            </div>
          </label>

          <!-- 模型:三个角色各自独立(embedding/rerank/query 模型本就不同),都要单独选,从不复用。
               拉取走「该角色的地址/密钥」,留空则自动用 Embedding 的地址/密钥去拉。 -->
          <label class="bbs-modal-field">
            <span class="bbs-modal-label">Mô hình</span>
            <div class="bbs-model-row">
              <div class="bbs-combo">
                <input
                  v-model="apiSettings.vector[role.key].model"
                  class="bbs-input"
                  :placeholder="(vecModels[role.key]?.length) ? 'Tìm hoặc nhập tên mô hình…' : 'Tên mô hình, hoặc nhấn nút bên phải để tải về'"
                  :disabled="!apiSettings.vector.enabled"
                  @focus="openVecModelMenu(role.key)"
                  @input="vecModelQuery = apiSettings.vector[role.key].model; vecModelMenuOpen = role.key"
                  @blur="closeVecModelMenuSoon"
                />
                <span
                  v-if="vecModels[role.key]?.length"
                  class="bbs-combo-caret"
                  :class="{ 'is-open': vecModelMenuOpen === role.key }"
                  aria-hidden="true"
                />
                <ul v-if="vecModelMenuOpen === role.key && vecModels[role.key]?.length" class="bbs-combo-menu">
                  <li v-if="!filteredVecModels(role.key).length" class="bbs-combo-empty">Không có mô hình khớp</li>
                  <li
                    v-for="m in filteredVecModels(role.key)"
                    :key="m"
                    class="bbs-combo-item"
                    :class="{ 'is-active': m === apiSettings.vector[role.key].model }"
                    @mousedown.prevent="pickVecModel(role.key, m)"
                  >
                    {{ m }}
                  </li>
                </ul>
              </div>
              <button
                class="bbs-icon-mini"
                type="button"
                :title="vecLoadingModels[role.key] ? 'Đang tải…' : 'Tải danh sách mô hình'"
                :disabled="!apiSettings.vector.enabled || vecLoadingModels[role.key]"
                @click="pullVecModels(role.key)"
              >
                <Icon name="refresh" />
              </button>
            </div>
          </label>
          <p v-if="vecModelMsg[role.key]" class="bbs-field-hint">{{ vecModelMsg[role.key] }}</p>

          <!-- 超时/重试(+ Query 重写的最大 token):各角色独立(默认 embedding 10s / rerank 20s / query 90s),不随地址复用回落。
               grid auto-fit:空间够就一行排开,不够自动换行。 -->
          <div class="bbs-vec-io">
            <label class="bbs-vec-io-item">
              <span class="bbs-modal-label">Thời gian chờ (giây)</span>
              <input
                v-model.number="apiSettings.vector[role.key].timeoutSec"
                class="bbs-input bbs-num-sm"
                type="number"
                min="1"
                :disabled="!apiSettings.vector.enabled"
              />
            </label>
            <label class="bbs-vec-io-item">
              <span class="bbs-modal-label">Số lần thử lại khi thất bại</span>
              <input
                v-model.number="apiSettings.vector[role.key].retries"
                class="bbs-input bbs-num-sm"
                type="number"
                min="0"
                :disabled="!apiSettings.vector.enabled"
              />
            </label>
            <label v-if="role.key === 'queryRewrite'" class="bbs-vec-io-item">
              <span class="bbs-modal-label">Token đầu ra tối đa</span>
              <input
                v-model.number="apiSettings.vector.queryRewriteMaxTokens"
                class="bbs-input bbs-num-sm"
                type="number"
                min="256"
                :disabled="!apiSettings.vector.enabled"
              />
            </label>
          </div>

          </div>
            </div>
          </div>
        </div>

        <hr class="bbs-rule" />

        <!-- 召回参数:机制说明 + 进阶旋钮整体折叠,默认收起,不淹没上方端点配置。 -->
        <Collapsible title="Tham số truy hồi" :open="false">
          <div class="bbs-vec-recall" :class="{ 'is-disabled': !apiSettings.vector.enabled }">
            <p class="bbs-field-hint">
              Trước tiên tính độ tương đồng embedding trên toàn bộ chỉ mục vectơ, lấy vài mục điểm cao nhất đưa vào rerank; sau khi rerank chấm điểm thì chia hai mức:
              mục điểm cao gửi nguyên toàn văn, mục điểm thấp hơn nhưng vẫn qua ngưỡng embedding thì gửi tóm tắt; tổng hai mức không vượt quá 「Số mục truy hồi cuối cùng」.
            </p>

            <p class="bbs-field-hint">
              Trước khi sinh nội dung, dùng mô hình nhỏ (phần 「Viết lại Query」 ở trên) để viết lại cốt truyện hiện tại thành nhiều query tìm kiếm, truy hồi nhiều hướng nên đầy đủ hơn.
              <strong>Viết lại truy vấn là bước bắt buộc của truy hồi, phải cấu hình sẵn mô hình 「Viết lại Query」; chưa cấu hình hoặc viết lại thất bại thì lượt đó không truy hồi.</strong>
              Mỗi lượt tốn thêm một yêu cầu tới mô hình nhỏ (độ trễ tăng nhẹ).
            </p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Độ sâu chèn nội dung truy hồi</span>
            <input
              v-model.number="apiSettings.vector.recall.injectionDepth"
              class="bbs-input bbs-num"
              type="number"
              min="0"
              step="1"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Độ sâu mà nội dung truy hồi được chèn vào cuộc trò chuyện. 0 = D0, sát nhất với tin nhắn mới nhất của người dùng; số càng lớn thì càng lùi lên trước.</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Số ứng viên cho Rerank</span>
            <input
              v-model.number="apiSettings.vector.recall.rerankCandidates"
              class="bbs-input bbs-num"
              type="number"
              min="1"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Lấy N mục đầu theo độ tương đồng embedding để đưa vào rerank sắp xếp tinh (càng lớn càng chính xác nhưng càng chậm).</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Ngưỡng Embedding</span>
            <input
              v-model.number="apiSettings.vector.recall.embeddingThreshold"
              class="bbs-input bbs-num"
              type="number"
              step="0.01"
              min="0"
              max="1"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Ngưỡng vào của mức tóm tắt: nội dung có độ tương đồng embedding thấp hơn giá trị này thì đến tóm tắt cũng không truy hồi (0~1).</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Ngưỡng Rerank</span>
            <input
              v-model.number="apiSettings.vector.recall.rerankThreshold"
              class="bbs-input bbs-num"
              type="number"
              step="0.01"
              min="0"
              max="1"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Mục có điểm rerank ≥ giá trị này thì gửi nguyên toàn văn; thấp hơn nhưng vẫn qua ngưỡng embedding thì lùi xuống gửi tóm tắt (0~1).</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Số mục gửi toàn văn</span>
            <input
              v-model.number="apiSettings.vector.recall.fullTextCount"
              class="bbs-input bbs-num"
              type="number"
              min="0"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Mức toàn văn lấy tối đa mấy mục để gửi nguyên văn (số còn lại dù qua ngưỡng rerank cũng lùi xuống gửi tóm tắt).</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Số mục truy hồi cuối cùng</span>
            <input
              v-model.number="apiSettings.vector.recall.finalRecallCount"
              class="bbs-input bbs-num"
              type="number"
              min="0"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">Giới hạn tổng số mục truy hồi (toàn văn + tóm tắt cộng lại); thiếu toàn văn thì lấy tóm tắt bù, không bù đủ cũng không sao.</p>

          <label class="bbs-num-row">
            <span class="bbs-field-label">Số tầng AI để bắt đầu truy hồi</span>
            <input
              v-model.number="apiSettings.vector.recall.minAiFloors"
              class="bbs-input bbs-num"
              type="number"
              min="0"
              :disabled="!apiSettings.vector.enabled"
            />
          </label>
          <p class="bbs-field-hint">
            Khi số tin nhắn AI của cuộc trò chuyện ít hơn giá trị này thì không kích hoạt truy hồi (0 = không giới hạn). Giai đoạn đầu cốt truyện có ít ký ức cũ, bỏ qua sẽ tiết kiệm hạn mức và độ trễ.
            Ngoài ra: khi mọi tin nhắn vẫn còn nằm trong cửa sổ trượt và được gửi toàn văn thì cũng tự động bỏ qua (không có tầng cũ ngoài cửa sổ để truy hồi); hồ sơ cũ của 「Tạo cuộc trò chuyện mới kèm dữ liệu」 không bị giới hạn này, luôn được truy hồi.
          </p>
          </div>
        </Collapsible>

        <hr class="bbs-rule" />

        <!-- 索引维护:把当前聊天的叶子摘要补建/对账进向量库 -->
        <div class="bbs-vec-recall" :class="{ 'is-disabled': !apiSettings.vector.enabled }">
          <div class="bbs-vec-head">
            <span class="bbs-field-label">Bảo trì chỉ mục</span>
            <span
              v-if="vecBackend !== 'unknown'"
              class="bbs-vec-backend"
              :class="vecBackend === 'backend' ? 'is-backend' : 'is-local'"
            >
              {{ vecBackend === 'backend' ? 'Bách Bảo Khố' : 'Trình duyệt' }}
            </span>
          </div>
          <p class="bbs-field-hint">
            Bình thường thì tóm tắt lá được lập chỉ mục tự động ngay khi sinh ra; nếu bạn bật ký ức vectơ giữa chừng, có thể bổ sung thủ công các tóm tắt sẵn có của cuộc trò chuyện này vào kho vectơ.
            Việc xóa sạch chỉ xóa chỉ mục của riêng cuộc trò chuyện này, không đụng tới ảnh chụp hồ sơ cũ kế thừa từ 「Tạo cuộc trò chuyện mới kèm dữ liệu」.
          </p>
          <p v-if="vecBackend === 'local'" class="bbs-field-hint">
            Chế độ cục bộ: chỉ mục lưu trong trình duyệt, chỉ truy hồi trong cuộc trò chuyện hiện tại, không dùng chung giữa các cuộc trò chuyện hay giữa các thiết bị. Cài backend Bách Bảo Khố thì khôi phục được đầy đủ khả năng.
          </p>
          <div class="bbs-vec-index-actions">
            <button
              class="bbs-btn bbs-btn-sm"
              type="button"
              :disabled="!apiSettings.vector.enabled || vecIndexing || vecClearing"
              @click="doRebuildIndex"
            >
              {{ vecIndexing ? 'Đang lập chỉ mục…' : 'Dựng lại chỉ mục vectơ của cuộc trò chuyện này' }}
            </button>
            <button
              class="bbs-btn bbs-btn-sm bbs-btn-danger"
              type="button"
              :disabled="!apiSettings.vector.enabled || vecIndexing || vecClearing"
              @click="doClearIndex"
              @blur="vecClearConfirm = false"
            >
              <Icon name="trash" />
              {{ vecClearing ? 'Đang xóa…' : vecClearConfirm ? 'Nhấn lần nữa để xác nhận xóa' : 'Xóa chỉ mục của cuộc trò chuyện này' }}
            </button>
          </div>
          <p v-if="vecIndexMsg" class="bbs-field-hint">{{ vecIndexMsg }}</p>
        </div>

        <hr class="bbs-rule" />

        <!-- 上次召回详情:把上一次召回各阶段的中间结果可视化,便于调参/排障(reactive 自动刷新) -->
        <Collapsible title="Chi tiết lần truy hồi gần nhất" :open="false">
          <p v-if="!recallDebug.at" class="bbs-field-hint">
            Chưa có bản ghi truy hồi nào. Sau khi cấu hình xong kênh vectơ, hãy gửi một tin nhắn để kích hoạt truy hồi, nơi này sẽ hiển thị kết quả của từng giai đoạn: viết lại / tìm kiếm / sắp xếp lại / chèn.
          </p>
          <div v-else class="bbs-dbg">
            <!-- 状态横幅:左侧圆点按语气配色,右侧时间 -->
            <div class="bbs-dbg-banner" :class="`is-${recallStatusKind}`">
              <span class="bbs-dbg-dot" aria-hidden="true"></span>
              <span class="bbs-dbg-status-text">{{ recallDebug.status }}</span>
              <span class="bbs-dbg-time">{{ fmtRecallTime(recallDebug.at) }}</span>
            </div>

            <!-- 四阶段各自可折叠,默认收起;标题带计数 -->
            <Collapsible :title="`1 · Viết lại truy vấn · ${recallDebug.queries.length} Q`" :open="false">
              <p v-if="recallDebug.intent" class="bbs-dbg-intent">
                <span class="bbs-dbg-tag">INTENT</span><span class="bbs-dbg-intent-text">{{ recallDebug.intent }}</span>
              </p>
              <ul v-if="recallDebug.queries.length" class="bbs-dbg-qlist">
                <li v-for="(q, i) in recallDebug.queries" :key="i" class="bbs-dbg-qitem">
                  <span class="bbs-dbg-qno">Q{{ i + 1 }}</span><span class="bbs-dbg-qtext">{{ q }}</span>
                </li>
              </ul>
              <p v-else class="bbs-dbg-empty">Không có</p>
            </Collapsible>

            <Collapsible :title="`2 · Tìm kiếm Embedding · ${recallDebug.embedding.length} mục`" :open="false">
              <ul v-if="recallDebug.embedding.length" class="bbs-dbg-cards">
                <li v-for="(h, i) in recallDebug.embedding" :key="i" class="bbs-dbg-card">
                  <div class="bbs-dbg-card-top">
                    <span class="bbs-dbg-src" :title="`Nguồn ${qLabel(h.queryIndex)}`">{{ qLabel(h.queryIndex) }}</span>
                    <span class="bbs-dbg-from" :class="{ 'is-bundle': h.source === 'Hồ sơ cũ' }">{{ h.source }}</span>
                    <span v-if="h.storyTime" class="bbs-dbg-when">【{{ h.storyTime }}】</span>
                    <span class="bbs-dbg-num">{{ h.similarity.toFixed(3) }}</span>
                  </div>
                  <div class="bbs-dbg-bar"><i :style="{ width: scorePct(h.similarity) + '%' }"></i></div>
                  <p class="bbs-dbg-prev">{{ h.preview }}</p>
                </li>
              </ul>
              <p v-else class="bbs-dbg-empty">Không có</p>
            </Collapsible>

            <Collapsible :title="`3 · Phân mức Rerank · ${recallDebug.rerank.length} mục`" :open="false">
              <ul v-if="recallDebug.rerank.length" class="bbs-dbg-cards">
                <li v-for="(h, i) in recallDebug.rerank" :key="i" class="bbs-dbg-card" :class="{ 'is-dropped': h.tier === 'drop' }">
                  <div class="bbs-dbg-card-top">
                    <span class="bbs-dbg-tier" :class="`is-${h.tier}`">{{ TIER_LABEL[h.tier] }}</span>
                    <span class="bbs-dbg-from" :class="{ 'is-bundle': h.source === 'Hồ sơ cũ' }">{{ h.source }}</span>
                    <span v-if="h.storyTime" class="bbs-dbg-when">【{{ h.storyTime }}】</span>
                    <span class="bbs-dbg-num">{{ h.rerankScore.toFixed(3) }}</span>
                  </div>
                  <div class="bbs-dbg-bar" :class="`tier-${h.tier}`"><i :style="{ width: scorePct(h.rerankScore) + '%' }"></i></div>
                  <p class="bbs-dbg-prev">{{ h.preview }}</p>
                </li>
              </ul>
              <p v-else class="bbs-dbg-empty">Không có (rerank chưa chạy hoặc không có ứng viên)</p>
            </Collapsible>

            <Collapsible title="4 · Nội dung chèn cuối cùng" :open="false">
              <pre v-if="recallDebug.injectedText" class="bbs-dbg-pre">{{ recallDebug.injectedText }}</pre>
              <p v-else class="bbs-dbg-empty">Lượt này không chèn gì.</p>
            </Collapsible>
          </div>
        </Collapsible>
      </Collapsible>

      <!-- 带数据创建新对话 -->
      <Collapsible title="Tạo cuộc trò chuyện mới kèm dữ liệu" :open="false">
        <p class="bbs-field-hint">
          Đóng gói 「cửa sổ toàn văn gần nhất + tóm tắt lịch sử đã gộp + trạng thái hiện tại (thời gian/địa điểm, bối cảnh, vật phẩm, nhân vật, kế hoạch, biến số)」 của cuộc trò chuyện hiện tại rồi tạo một cuộc trò chuyện mới mang theo.
          Cuộc trò chuyện mới phát lại một 「lá mầm」 để khôi phục trạng thái, cốt truyện cũ đi theo dưới dạng tóm tắt; nếu đã bật ký ức vectơ thì cuộc trò chuyện cũ sẽ được chụp lại,
          cuộc trò chuyện mới có thể truy hồi vectơ nội dung của nó (cộng dồn qua từng lần, các nhánh cũng tự kế thừa).
        </p>
        <div v-if="carryPlan" class="bbs-field-hint">
          Sẽ mang theo: {{ carryPlan.aiCount }} tin nhắn AI / {{ carryPlan.carryCount }} tin nhắn thực tế; tóm tắt cốt truyện cũ: {{ carryPlan.recapLen > 0 ? 'có' : 'không' }}.
        </div>
        <button
          class="bbs-btn bbs-btn-sm bbs-btn-primary"
          type="button"
          :disabled="carrying || !carryPlan?.hasData"
          @click="carryConfirmOpen = true"
        >
          {{ carrying ? 'Đang tạo…' : 'Tạo cuộc trò chuyện mới kèm dữ liệu' }}
        </button>
        <p v-if="carryMsg" class="bbs-field-hint">{{ carryMsg }}</p>
      </Collapsible>

      <!-- 从 Horae 迁移 -->
      <Collapsible title="Di chuyển từ Horae" :open="false">
        <p class="bbs-field-hint">
          Chuyển tóm tắt, vật phẩm, kế hoạch của Horae bản cũ trong cuộc trò chuyện này sang đây. Mỗi cuộc trò chuyện cần chuyển thì nhấn một lần, dữ liệu gốc của Horae không bị đụng tới.
        </p>
        <div v-if="migratePlan" class="bbs-field-hint">
          <template v-if="migratePlan.hasData">
            Đã phát hiện: {{ migratePlan.leafFloors }} tầng tạo được tóm tắt / {{ migratePlan.summaryCount }} tổng kết cũ /
            {{ migratePlan.itemCount }} vật phẩm / {{ migratePlan.planCount }} kế hoạch và huyền niệm.
            <span v-if="migratePlan.willOverwrite">⚠️ Cuộc trò chuyện hiện tại đã có dữ liệu của plugin này, việc di chuyển sẽ ghi đè.</span>
          </template>
          <template v-else>Không phát hiện dữ liệu cũ của Horae trong cuộc trò chuyện này (hãy mở cuộc trò chuyện có dữ liệu cũ trước).</template>
        </div>
        <button
          class="bbs-btn bbs-btn-sm bbs-btn-primary"
          type="button"
          :disabled="migrating || !migratePlan?.hasData"
          @click="migrateConfirmOpen = true"
        >
          {{ migrating ? 'Đang di chuyển…' : 'Di chuyển dữ liệu Horae của cuộc trò chuyện này' }}
        </button>
        <p v-if="migrateMsg" class="bbs-field-hint">{{ migrateMsg }}</p>
      </Collapsible>

      <!-- 获取数据 -->
      <Collapsible title="Lấy dữ liệu" :open="false">
        <p class="bbs-field-hint bbs-data-intro">
          Macro dùng được trong prompt, phần mô tả biến số và mọi nơi khác có hỗ trợ macro của ST. Toàn bộ giao diện, lệnh và cấu trúc trả về có thể xuất ra thành tài liệu cho tác giả plugin.
        </p>

        <div class="bbs-data-macros">
          <div v-for="macro in DATA_MACROS" :key="macro.token" class="bbs-data-macro">
            <div class="bbs-data-macro-main">
              <div class="bbs-data-macro-head">
                <span class="bbs-data-macro-title">{{ macro.title }}</span>
                <code class="bbs-data-token">{{ macro.token }}</code>
              </div>
              <p class="bbs-data-desc">{{ macro.desc }}</p>
            </div>
            <button
              class="bbs-icon-mini bbs-data-copy"
              type="button"
              :title="`Sao chép ${macro.token}`"
              :aria-label="`Sao chép ${macro.token}`"
              @click="copyDataMacro(macro.token)"
            >
              <Icon name="copy" />
            </button>
          </div>
        </div>

        <div class="bbs-data-export">
          <div class="bbs-data-export-text">
            <span class="bbs-field-label">Tài liệu giao diện công khai</span>
            <p class="bbs-data-desc">Tải PUBLIC_API.md, gồm JavaScript API, lệnh gạch chéo, macro, cấu trúc trả về và ví dụ sử dụng.</p>
          </div>
          <button class="bbs-btn bbs-btn-primary" type="button" @click="exportPublicApiDocument">
            <Icon name="download" />
            Xuất tài liệu
          </button>
        </div>
      </Collapsible>
    </div>

    <!-- 带数据创建新对话 / Horae 迁移 的确认弹窗 -->
    <ConfirmDialog
      v-model:open="carryConfirmOpen"
      title="Tạo cuộc trò chuyện mới kèm dữ liệu"
      confirm-text="Tạo và chuyển sang"
      @confirm="runCarryover"
    >
      Sẽ tạo một cuộc trò chuyện mới kèm dữ liệu dựa trên cuộc trò chuyện hiện tại rồi chuyển sang đó. Tiếp tục?
    </ConfirmDialog>
    <ConfirmDialog
      v-model:open="migrateConfirmOpen"
      title="Di chuyển từ Horae"
      confirm-text="Bắt đầu di chuyển"
      @confirm="runMigrate"
    >
      {{ migrateConfirmText }}
    </ConfirmDialog>

    <!-- ===== 渠道编辑弹窗 ===== -->
    <ModalMask :open="!!editingChannel" @close="closeChannel">
      <div v-if="editingChannel" class="bbs-modal" role="dialog" aria-modal="true" aria-label="Sửa kênh">
        <header class="bbs-modal-head">
          <span class="bbs-modal-title">Sửa kênh</span>
          <button class="bbs-icon-mini" type="button" title="Đóng" @click="closeChannel"><Icon name="close" /></button>
        </header>

        <label class="bbs-modal-field">
          <span class="bbs-modal-label">Tên kênh</span>
          <input v-model="editingChannel.name" class="bbs-input" placeholder="Tên kênh" />
        </label>
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">Địa chỉ API</span>
          <input v-model="editingChannel.url" class="bbs-input" placeholder="Ví dụ https://api.openai.com/v1" />
        </label>
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">Khóa API</span>
          <div class="bbs-model-row">
            <input
              v-model="editingChannel.key"
              class="bbs-input"
              :type="showKey ? 'text' : 'password'"
              placeholder="Khóa API"
            />
            <button
              class="bbs-icon-mini"
              type="button"
              :title="showKey ? 'Ẩn khóa' : 'Hiện khóa'"
              :aria-pressed="showKey"
              @click="showKey = !showKey"
            >
              <Icon :name="showKey ? 'eye-off' : 'eye'" />
            </button>
          </div>
        </label>
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">Mô hình</span>
          <div class="bbs-model-row">
            <!-- 可搜索 combobox:已拉取到模型列表时,聚焦弹出过滤菜单;没列表时就是普通输入框 -->
            <div class="bbs-combo">
              <input
                v-model="editingChannel.model"
                class="bbs-input"
                :placeholder="modelList.length ? 'Tìm hoặc nhập tên mô hình…' : 'Tên mô hình, ví dụ gpt-4o-mini'"
                @focus="openModelMenu"
                @input="modelQuery = editingChannel.model; modelMenuOpen = true"
                @blur="closeModelMenuSoon"
              />
              <!-- 自绘下拉三角(纯装饰,pointer-events:none → 点击穿透到输入框照常聚焦展开);仅在有可选模型时显示 -->
              <span v-if="modelList.length" class="bbs-combo-caret" :class="{ 'is-open': modelMenuOpen }" aria-hidden="true" />
              <ul v-if="modelMenuOpen && modelList.length" class="bbs-combo-menu">
                <li v-if="!filteredModels.length" class="bbs-combo-empty">Không có mô hình khớp</li>
                <li
                  v-for="m in filteredModels"
                  :key="m"
                  class="bbs-combo-item"
                  :class="{ 'is-active': m === editingChannel.model }"
                  @mousedown.prevent="pickModel(m)"
                >
                  {{ m }}
                </li>
              </ul>
            </div>
            <button
              class="bbs-icon-mini"
              type="button"
              :title="loadingModels[editingChannel.id] ? 'Đang tải…' : 'Tải danh sách mô hình'"
              :disabled="loadingModels[editingChannel.id]"
              @click="pullModels(editingChannel)"
            >
              <Icon name="refresh" />
            </button>
          </div>
        </label>
        <div class="bbs-channel-row">
          <label class="bbs-mini-field">
            <span>Nhiệt độ</span>
            <input v-model.number="editingChannel.temperature" class="bbs-input" type="number" step="0.1" min="0" max="2" />
          </label>
          <label class="bbs-mini-field">
            <span>Token tối đa</span>
            <input v-model.number="editingChannel.maxTokens" class="bbs-input" type="number" step="256" min="256" />
          </label>
          <label class="bbs-mini-field">
            <span>Thời gian chờ (giây)</span>
            <input v-model.number="editingChannel.timeoutSec" class="bbs-input" type="number" step="10" min="1" />
          </label>
          <!-- 思考强度:自绘下拉(跟随主题;原生 select 的弹出层由系统渲染,主题管不到)。
               auto 是显式选项,值为空串 = 不发送该参数 -->
          <div class="bbs-mini-field">
            <span>Cường độ suy nghĩ</span>
            <BbsSelect
              v-model="editingChannel.reasoningEffort"
              :options="REASONING_EFFORT_OPTIONS"
              aria-label="Cường độ suy nghĩ"
            />
          </div>
        </div>
        <span class="bbs-field-hint">
          {{
            editingPresetMode === 'independent'
              ? 'Không biết chọn cường độ suy nghĩ nào thì chọn auto; dòng DeepSeek khuyên dùng max'
              : 'Ở chế độ preset, chọn auto sẽ dùng cường độ suy nghĩ có trong preset đã chọn; cũng có thể tự chọn mức để ghi đè'
          }}
        </span>
        <label class="bbs-switch-row">
          <span class="bbs-modal-label">Truyền theo luồng</span>
          <input v-model="editingChannel.stream" type="checkbox" class="bbs-checkbox" />
        </label>
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">Tham số loại trừ</span>
          <input
            v-model="excludeParamsText"
            class="bbs-input"
            type="text"
            placeholder="Cách nhau bằng dấu phẩy, ví dụ temperature, max_tokens"
          />
          <span class="bbs-field-hint">Các tham số này sẽ bị xóa khỏi thân yêu cầu trước khi gửi, dùng để tránh lỗi ở những endpoint tương thích không chấp nhận tham số đó. Cách nhau bằng dấu phẩy, để trống thì không loại trừ gì.</span>
        </label>
        <div class="bbs-assign">
          <div class="bbs-assign-row">
            <span class="bbs-modal-label">Ghép prompt</span>
            <BbsSelect v-model="editingPresetModeSel" :options="PRESET_MODE_OPTIONS" class="bbs-assign-select" aria-label="Cách ghép prompt của kênh này" />
          </div>
          <div v-if="editingPresetMode === 'named-preset'" class="bbs-assign-row">
            <span class="bbs-modal-label">Preset chỉ định</span>
            <BbsSelect v-model="editingPresetName" :options="editingPresetOptions" class="bbs-assign-select" aria-label="Preset ST mà kênh này dùng" />
          </div>
        </div>
        <span v-if="editingPresetMode !== 'independent'" class="bbs-field-hint">
          Mượn preset của ST để ghép yêu cầu, gửi qua kênh này (cần Tavern Helper; dùng chung thiết lập này với Bách Bảo Hội).
        </span>
        <span v-if="editingPresetMode !== 'independent' && presetHelperMissing" class="bbs-field-hint bbs-text-danger">
          Không phát hiện Tavern Helper, tóm tắt ở chế độ preset sẽ thất bại
        </span>
        <p v-if="testing[editingChannel.id]" class="bbs-channel-test">{{ testing[editingChannel.id] }}</p>

        <footer class="bbs-modal-foot">
          <!-- 删除靠左、与右侧主操作拉开,破坏性动作不与「完成」相邻,降低误触。
               删除:始终显示文字;测试:PC 显「测试渠道」,移动端只显「测试」(短版,省版面) -->
          <button class="bbs-btn bbs-btn-danger" type="button" @click="askRemoveChannel">
            <Icon name="trash" /> Xóa
          </button>
          <span class="bbs-modal-foot-spacer"></span>
          <button class="bbs-btn" type="button" title="Kiểm tra kênh" @click="doTest(editingChannel)">
            <Icon name="plug" /> <span class="bbs-btn-label-full">Kiểm tra kênh</span><span class="bbs-btn-label-short">Kiểm tra</span>
          </button>
          <button class="bbs-btn bbs-btn-primary" type="button" @click="confirmChannel">Xong</button>
        </footer>

        <!-- 删除渠道二次确认:叠在渠道弹窗之上。置于 v-if="editingChannel" 块内,
             渠道为 null 时整体不渲染——既合语义,也让 editingChannel.name 类型收窄。
             ConfirmDialog 自身 teleport + top-layer,放这儿不影响其渲染层级。 -->
        <ConfirmDialog
          v-model:open="confirmDeleteOpen"
          title="Xóa kênh"
          confirm-text="Xóa"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmRemoveChannel"
        >
          Xác nhận xóa kênh 「{{ editingChannel.name || 'Kênh chưa đặt tên' }}」? Thao tác này không hoàn tác được, các tác vụ đang chỉ định kênh này sẽ bị bỏ trống.
        </ConfirmDialog>
      </div>
    </ModalMask>

    <!-- ===== 提示词编辑弹窗 ===== -->
    <ModalMask :open="!!editingPrompt" @close="closePrompt">
      <div v-if="editingPrompt" class="bbs-modal bbs-modal-wide" role="dialog" aria-modal="true" :aria-label="`Sửa ${editingPrompt.label}`">
        <header class="bbs-modal-head">
          <span class="bbs-modal-title">Sửa {{ editingPrompt.label }}</span>
          <button class="bbs-icon-mini" type="button" title="Đóng" @click="closePrompt"><Icon name="close" /></button>
        </header>

        <p class="bbs-modal-label">{{ editingPrompt.hint }}</p>

        <!-- 可用宏:点一下插入到光标处 -->
        <div class="bbs-macro-bar">
          <span class="bbs-macro-tip">Nhấn để chèn macro:</span>
          <button
            v-for="mac in editingPrompt.macros"
            :key="mac.token"
            class="bbs-macro"
            type="button"
            :title="mac.desc"
            @click="insertMacro(mac.token)"
          >
            {{ mac.token }}
          </button>
        </div>

        <textarea
          ref="promptArea"
          v-model="promptDraft"
          class="bbs-input bbs-prompt-area"
          spellcheck="false"
          rows="16"
        ></textarea>

        <footer class="bbs-modal-foot">
          <button class="bbs-btn bbs-btn-danger" type="button" @click="resetPrompt">
            <Icon name="refresh" /> Khôi phục mặc định
          </button>
          <span class="bbs-modal-foot-spacer"></span>
          <button class="bbs-btn" type="button" @click="closePrompt">Hủy</button>
          <button class="bbs-btn bbs-btn-primary" type="button" @click="savePrompt">Xong</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 排除角色弹窗:搜索 + 勾选列表 ===== -->
    <ModalMask :open="excludeOpen" @close="closeExclude">
      <div class="bbs-modal" role="dialog" aria-modal="true" aria-label="Sửa danh sách loại trừ">
        <header class="bbs-modal-head">
          <span class="bbs-modal-title">Loại trừ nhân vật</span>
          <button class="bbs-icon-mini" type="button" title="Đóng" @click="closeExclude"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeSearch"
          class="bbs-input"
          type="search"
          placeholder="Tìm tên nhân vật…"
          spellcheck="false"
        />

        <div class="bbs-exclude-list">
          <label v-for="name in filteredCharNames" :key="name" class="bbs-exclude-row">
            <input
              type="checkbox"
              class="bbs-checkbox"
              :checked="isExcluded(name)"
              @change="toggleExcluded(name)"
            />
            <span class="bbs-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!charNames.length" class="bbs-field-hint">Chưa đọc được danh sách nhân vật. Hãy nạp thẻ nhân vật trong ST trước.</p>
          <p v-else-if="!filteredCharNames.length" class="bbs-field-hint">Không có nhân vật nào khớp 「{{ excludeSearch }}」.</p>
        </div>

        <footer class="bbs-modal-foot">
          <span class="bbs-exclude-count">Tổng {{ charNames.length }} nhân vật · đã loại trừ {{ apiSettings.excludedChars.length }}</span>
          <span class="bbs-modal-foot-spacer"></span>
          <button class="bbs-btn bbs-btn-primary" type="button" @click="closeExclude">Xong</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 排除世界书弹窗:搜索 + 勾选列表(复刻排除角色) ===== -->
    <ModalMask :open="excludeWorldOpen" @close="closeExcludeWorld">
      <div class="bbs-modal" role="dialog" aria-modal="true" aria-label="Sửa danh sách World Info loại trừ">
        <header class="bbs-modal-head">
          <span class="bbs-modal-title">Loại trừ cả quyển World Info</span>
          <button class="bbs-icon-mini" type="button" title="Đóng" @click="closeExcludeWorld"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeWorldSearch"
          class="bbs-input"
          type="search"
          placeholder="Tìm tên World Info…"
          spellcheck="false"
        />

        <div class="bbs-exclude-list">
          <label v-for="name in filteredWorldNames" :key="name" class="bbs-exclude-row">
            <input
              type="checkbox"
              class="bbs-checkbox"
              :checked="isWorldExcluded(name)"
              @change="toggleWorldExcluded(name)"
            />
            <span class="bbs-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!worldNames.length" class="bbs-field-hint">Chưa đọc được World Info nào. Hãy nạp / gắn World Info trong ST trước.</p>
          <p v-else-if="!filteredWorldNames.length" class="bbs-field-hint">Không có World Info nào khớp 「{{ excludeWorldSearch }}」.</p>
        </div>

        <footer class="bbs-modal-foot">
          <span class="bbs-exclude-count">Tổng {{ worldNames.length }} quyển · đã loại trừ {{ apiSettings.excludedWorldNames.length }}</span>
          <span class="bbs-modal-foot-spacer"></span>
          <button class="bbs-btn bbs-btn-primary" type="button" @click="closeExcludeWorld">Xong</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 更新确认弹窗 ===== -->
    <ConfirmDialog
      v-model:open="updateConfirmOpen"
      title="Phát hiện phiên bản mới"
      confirm-text="Cập nhật và tải lại"
      busy-text="Đang cập nhật…"
      :busy="updateState.updating"
      @confirm="confirmUpdate"
    >
      Phiên bản hiện tại v{{ updateState.current || '—' }}, phiên bản mới nhất v{{ updateState.latest }}.<br />
      Cập nhật ngay chứ? Sau khi cập nhật xong, trang sẽ tự tải lại để có hiệu lực.
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.bbs-page {
  display: flex;
  flex-direction: column;
}
.bbs-sections {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* —— 标题行:左标题 + 右版本号(及更新按钮) —— */
.bbs-page-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.bbs-ver-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
/* 版本标签:实心强调底 + 白字(粉彩=粉底白字,各主题随 --bbs-accent 自适应) */
.bbs-ver {
  border: 0;
  padding: 7px 12px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent);
  color: var(--bbs-accent-ink);
  cursor: pointer;
  font-family: var(--bbs-font-mono);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  transition: opacity var(--bbs-dur) var(--bbs-ease);
}
.bbs-ver:hover {
  opacity: 0.88;
}
.bbs-ver:disabled {
  cursor: default;
}
.bbs-ver:focus-visible {
  outline: 2px solid var(--bbs-accent);
  outline-offset: 2px;
}

.bbs-field {
  margin-bottom: 18px;
}
.bbs-field:last-child {
  margin-bottom: 0;
}
.bbs-field-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.bbs-field-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--bbs-ink);
}
/* 字段右上角的数值(如透明度百分比) */
.bbs-field-value {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--bbs-accent);
}

/* 滑块:用主题色,跨浏览器统一外观 */
.bbs-range {
  width: 100%;
  height: 4px;
  margin: 6px 0 12px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-surface-2);
  outline: none;
  -webkit-appearance: none;
  appearance: none;
  cursor: pointer;
}
.bbs-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent);
  border: 2px solid var(--bbs-surface);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
}
.bbs-range::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent);
  border: 2px solid var(--bbs-surface);
}
.bbs-range:focus-visible {
  outline: 2px solid var(--bbs-accent);
  outline-offset: 3px;
}
.bbs-field-hint {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--bbs-ink-muted);
  line-height: 1.6;
}

/* 获取数据:宏速查列表 + 文档导出 */
.bbs-data-intro {
  margin-bottom: 10px;
}
.bbs-data-macros {
  border-top: 1px solid var(--bbs-line);
}
.bbs-data-macro {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--bbs-line);
}
.bbs-data-macro-main {
  flex: 1 1 auto;
  min-width: 0;
}
.bbs-data-macro-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.bbs-data-macro-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bbs-ink);
}
.bbs-data-token {
  max-width: 100%;
  color: var(--bbs-accent);
  font-family: var(--bbs-font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.bbs-data-desc {
  margin: 4px 0 0;
  color: var(--bbs-ink-muted);
  font-size: 12px;
  line-height: 1.55;
}
.bbs-data-copy {
  flex: 0 0 auto;
}
.bbs-data-export {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 16px;
}
.bbs-data-export-text {
  flex: 1 1 auto;
  min-width: 0;
}

.bbs-segmented {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  background: var(--bbs-surface-2);
  border-radius: var(--bbs-radius);
}
/* 主题选项可能较多/标签较长:允许换行,窄屏下不溢出 */
.bbs-segmented-wrap {
  display: flex;
  flex-wrap: wrap;
}
.bbs-seg {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 18px;
  background: transparent;
  border: 0;
  border-radius: var(--bbs-radius-sm);
  color: var(--bbs-ink-soft);
  font-family: var(--bbs-font-sans);
  font-size: 13px;
  cursor: pointer;
  transition:
    background var(--bbs-dur) var(--bbs-ease),
    color var(--bbs-dur) var(--bbs-ease);
}
.bbs-seg:hover {
  color: var(--bbs-ink);
}
.bbs-seg.is-on {
  background: var(--bbs-surface);
  color: var(--bbs-accent);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.08);
}

/* 任务指派 */
.bbs-assign {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bbs-assign-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.bbs-field-hint.bbs-text-danger {
  color: var(--bbs-danger);
}
/* 指派下拉:占右半区(渠道名可能长,给足宽度再截断),小一号字与其它设置行一致。
   带上父级选择器是为了压过 BbsSelect 根节点自带的 width:100%——两者同特异度时靠
   样式表先后决定胜负,那取决于打包顺序,不可靠 */
.bbs-assign-row .bbs-assign-select {
  flex: 0 1 60%;
  min-width: 0;
}
.bbs-assign-select :deep(.bbs-select-trigger) {
  font-size: 12px;
}
/* —— 模型可搜索 combobox —— */
.bbs-combo {
  position: relative;
  flex: 1;
  min-width: 0;
}
.bbs-combo .bbs-input {
  width: 100%;
  padding-right: 26px; /* 给右侧自绘三角让位,文字不压到箭头 */
}
/* 自绘下拉三角:与原生 <select> 同款 SVG,贴右侧居中;展开时翻转。装饰元素不拦点击 */
.bbs-combo-caret {
  position: absolute;
  top: 50%;
  right: 8px;
  width: 14px;
  height: 14px;
  transform: translateY(-50%);
  pointer-events: none;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M6 9.5 12 15.5 18 9.5'/></svg>");
  background-repeat: no-repeat;
  background-position: center;
  background-size: 14px;
  transition: transform 0.15s ease;
}
.bbs-combo-caret.is-open {
  transform: translateY(-50%) rotate(180deg);
}
/* 过滤菜单:绝对定位贴在输入框下方,限高滚动,长列表不撑爆弹窗 */
.bbs-combo-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 6;
  list-style: none;
  margin: 0;
  padding: 4px;
  max-height: 220px;
  overflow-y: auto;
  background: var(--bbs-surface);
  border: 1px solid var(--bbs-line-strong);
  border-radius: var(--bbs-radius-sm);
  box-shadow: var(--bbs-shadow);
}
.bbs-combo-item {
  padding: 7px 9px;
  border-radius: var(--bbs-radius-sm);
  font-size: 12.5px;
  color: var(--bbs-ink);
  cursor: pointer;
  word-break: break-all;
}
.bbs-combo-item:hover {
  background: var(--bbs-surface-2);
}
.bbs-combo-item.is-active {
  color: var(--bbs-accent);
  font-weight: 600;
}
.bbs-combo-empty {
  padding: 7px 9px;
  font-size: 12px;
  color: var(--bbs-ink-muted);
}

/* 小一号按钮:用于「添加渠道」等次级操作 */
.bbs-btn-sm {
  padding: 6px 11px;
  font-size: 12px;
}

/* 悬浮球图标配置:预览方块 + 操作按钮 */
.bbs-orb-config {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
}
.bbs-orb-preview {
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--bbs-line-strong);
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-surface);
  color: var(--bbs-accent);
  font-size: 22px;
  overflow: hidden;
}
.bbs-orb-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
/* 预览随所选形状变化,让用户直观看到效果 */
.bbs-orb-preview.shape-bookmark {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 78%, 0 100%);
  border-color: transparent;
}
.bbs-orb-preview.shape-circle {
  border-radius: 999px;
}
.bbs-orb-preview.shape-square {
  border-radius: 12px;
}
.bbs-orb-config-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* 测试按钮文字:默认(PC)显完整版,短版藏起;窄屏在媒体查询里互换 */
.bbs-btn-label-short {
  display: none;
}

/* 渠道:顶部操作条(标签 + 添加按钮) */
.bbs-channel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

/* 渠道:紧凑只读列表,每渠道一行,点行进弹窗编辑 */
.bbs-channel-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bbs-channel-item {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
/* 行主体:整块可点,左名字右模型 */
.bbs-channel-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface-2);
  color: var(--bbs-ink);
  font-family: var(--bbs-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbs-dur) var(--bbs-ease), background var(--bbs-dur) var(--bbs-ease);
}
.bbs-channel-open:hover {
  border-color: var(--bbs-accent);
  background: var(--bbs-surface);
}
/* 渠道名:完整显示,允许换行,占据剩余空间 */
.bbs-channel-item-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  word-break: break-word;
}
/* 模型名:次要信息,过长则截断,不挤占名字 */
.bbs-channel-item-model {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--bbs-ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 弹窗底部:spacer 把删除键推到最左,与右侧操作分隔 */
.bbs-modal-foot-spacer {
  flex: 1 1 auto;
}
/* 危险操作按钮:描边低调,hover 才显红,避免误触 */
.bbs-btn-danger {
  color: var(--bbs-danger);
  border-color: var(--bbs-line-strong);
}
.bbs-btn-danger:hover {
  color: var(--bbs-danger);
  border-color: var(--bbs-danger);
  background: var(--bbs-danger-soft);
}

.bbs-model-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.bbs-model-row .bbs-input {
  flex: 1;
}
.bbs-icon-mini:disabled {
  opacity: 0.5;
  cursor: default;
}
.bbs-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--bbs-line-strong);
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-surface);
  color: var(--bbs-ink-soft);
  cursor: pointer;
  font-size: 14px;
}
.bbs-icon-mini:hover {
  color: var(--bbs-accent);
  border-color: var(--bbs-accent);
}
.bbs-channel-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.bbs-mini-field {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--bbs-ink-muted);
}
.bbs-channel-test {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--bbs-ink-soft);
  word-break: break-all;
}

/* 摘要设置控件 */
.bbs-switch-row,
.bbs-num-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
}
/* 「启用向量记忆」是折叠区里独一行开关,不再额外加上 padding,贴合标题节奏 */
.bbs-vec-enable {
  padding-top: 0;
}
/* 紧跟开关行的分割线收掉上边距:开关行自带 8px 下 padding 已够,避免整块显得空旷 */
.bbs-vec-enable-rule {
  margin-top: 0;
}
.bbs-checkbox {
  /* flex 行里长文本会把固定宽高的复选框挤扁 → 禁止收缩,保持标准方形 */
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  accent-color: var(--bbs-accent);
  cursor: pointer;
}
.bbs-num {
  max-width: 110px;
  text-align: right;
}
/* 向量端点的超时/重试:两个短输入并排,label 在上、窄框在下,与上方模型行留出呼吸间距 */
.bbs-vec-io {
  display: grid;
  /* 列宽贴合内容(而非 1fr 等分撑满),三个框紧凑靠左;auto-fit 保证空间不够时自动折行。
     用 1fr 会把每个 item 拉满整行,item 内的 label 随之被 stretch 撑宽,看着间距很大。 */
  grid-template-columns: repeat(auto-fit, minmax(72px, max-content));
  gap: 14px;
  margin-top: 12px;
}
.bbs-vec-io-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bbs-num-sm {
  width: 72px;
  text-align: left;
}
/* 破限开关紧跟在超时/token 那栏之后:多留一点上间距,与上一栏拉开(只命中此处,不动通用 switch-row) */
.bbs-vec-io + .bbs-switch-row {
  margin-top: 6px;
}
/* 短选项下拉(如字数档位):贴合文字的窄宽,和右侧数字框对齐,不再撑满半行。
   同上,带父级压过组件根的 width:100% */
.bbs-num-row .bbs-select-narrow {
  width: auto;
  min-width: 65px;
  max-width: 150px;
}
.bbs-select-narrow :deep(.bbs-select-trigger) {
  font-size: 12px;
}

/* —— 总开关主控卡 —— */
/* 左缘一道金色书脊,呼应「书」的品牌;停用时整卡褪色、书脊转灰,状态一眼可辨 */
.bbs-master {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 16px;
  padding: 16px 18px 16px 16px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface);
  box-shadow: var(--bbs-shadow);
  transition: opacity var(--bbs-dur) var(--bbs-ease);
}
.bbs-master-spine {
  flex: 0 0 auto;
  align-self: stretch;
  width: 4px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent);
  transition: background var(--bbs-dur) var(--bbs-ease);
}
.bbs-master.is-off .bbs-master-spine {
  background: var(--bbs-line-strong);
}
.bbs-master.is-off .bbs-master-text {
  opacity: 0.7;
}
.bbs-master-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bbs-master-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--bbs-ink);
}

/* —— 通用滑动开关(总开关用,后续别处也可复用) —— */
.bbs-toggle {
  flex: 0 0 auto;
  position: relative;
  width: 46px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-line-strong);
  cursor: pointer;
  transition: background var(--bbs-dur) var(--bbs-ease);
}
.bbs-toggle.is-on {
  background: var(--bbs-accent);
}
.bbs-toggle:focus-visible {
  outline: 2px solid var(--bbs-accent);
  outline-offset: 2px;
}
.bbs-toggle-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--bbs-surface);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
  transition: transform var(--bbs-dur) var(--bbs-ease);
}
.bbs-toggle.is-on .bbs-toggle-knob {
  transform: translateX(20px);
}

/* —— 向量记忆:每个模型角色一组卡片(渠道 + 模型名两列) —— */
/* 向量端点卡片(Embedding/Rerank/Query 各一块,扁平填地址/密钥/模型) */
.bbs-vec-ep {
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface-2);
  transition: opacity var(--bbs-dur) var(--bbs-ease);
}
.bbs-vec-ep.is-disabled {
  opacity: 0.5;
}
/* 召回参数/索引维护整组在关闭向量记忆时一并置灰 */
.bbs-vec-recall.is-disabled {
  opacity: 0.5;
}
.bbs-vec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
/* 端点卡片折叠头:整条标题栏可点;收起时去掉下间距,卡片只剩一行标题。 */
.bbs-vec-toggle {
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bbs-ink);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.bbs-vec-toggle:focus-visible {
  outline: 2px solid var(--bbs-accent);
  outline-offset: 4px;
  border-radius: var(--bbs-radius-sm);
}
/* 折叠头不自带下间距,改由 body 的 padding-top 统一供给,
   这样三块标题到首行内容的距离一致(不受有无提示行影响),收起时随 grid 一并归零。 */
.bbs-vec-toggle.bbs-vec-head {
  margin-bottom: 0;
}
.bbs-vec-ep-body {
  padding-top: 12px;
}
.bbs-vec-chevron {
  font-size: 18px;
  color: var(--bbs-ink-muted);
  transition: transform var(--bbs-dur) var(--bbs-ease);
}
.bbs-vec-ep.is-collapsed .bbs-vec-chevron {
  transform: rotate(-90deg);
}
/* 展开动画:照搬 Collapsible 的 grid 0fr<->1fr,内容自适应高度,无需测量。 */
.bbs-vec-ep-outer {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows var(--bbs-dur) var(--bbs-ease);
}
.bbs-vec-ep.is-collapsed .bbs-vec-ep-outer {
  grid-template-rows: 0fr;
}
/* 展开态放开 overflow,否则会裁掉里面模型 combobox 绝对定位的下拉菜单(拉取模型后「点不开」);
   折叠动画期间仍需 hidden 来平滑揭示——用离散过渡延迟到动画结束(0.28s)才切 visible,收起时立即变回 hidden。
   allow-discrete 不支持的旧浏览器降级为立即切换:展开瞬间内容略溢出(小瑕疵),但下拉可用,不再点不开。 */
.bbs-vec-ep-inner {
  min-height: 0;
  overflow: visible;
  transition: overflow 0s var(--bbs-dur);
  transition-behavior: allow-discrete;
}
.bbs-vec-ep.is-collapsed .bbs-vec-ep-inner {
  overflow: hidden;
  transition-delay: 0s;
}
/* 向量后端类型标签:与摘要列表的「总结」标签同款(实心填充、白字),后端=强调色,本地降级=警告色 */
.bbs-vec-backend {
  box-sizing: border-box;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
  font-size: 11px;
  font-weight: 600;
  border-radius: var(--bbs-radius-sm);
  white-space: nowrap;
}
.bbs-vec-backend.is-backend {
  color: var(--bbs-accent-ink);
  background: var(--bbs-accent);
  border: 1px solid var(--bbs-accent);
}
.bbs-vec-backend.is-local {
  color: var(--bbs-accent-ink);
  background: var(--bbs-warning);
  border: 1px solid var(--bbs-warning);
}

/* —— 上次召回详情(调试面板):状态横幅 + 步骤分区 + 分数条卡片 —— */
.bbs-dbg {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 状态横幅:左色点 + 文案 + 时间 */
.bbs-dbg-banner {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-surface-2);
  border-left: 3px solid var(--bbs-line-strong);
}
.bbs-dbg-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bbs-ink-muted);
}
.bbs-dbg-banner.is-ok {
  border-left-color: var(--bbs-accent);
}
.bbs-dbg-banner.is-ok .bbs-dbg-dot {
  background: var(--bbs-accent);
}
.bbs-dbg-banner.is-warn {
  border-left-color: var(--bbs-warning);
}
.bbs-dbg-banner.is-warn .bbs-dbg-dot {
  background: var(--bbs-warning);
}
.bbs-dbg-banner.is-fail {
  border-left-color: var(--bbs-danger);
}
.bbs-dbg-banner.is-fail .bbs-dbg-dot {
  background: var(--bbs-danger);
}
.bbs-dbg-banner.is-pending .bbs-dbg-dot {
  background: var(--bbs-ink-soft);
}
.bbs-dbg-status-text {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--bbs-ink);
  word-break: break-word;
}
.bbs-dbg-time {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--bbs-ink-muted);
  font-variant-numeric: tabular-nums;
}

.bbs-dbg-empty {
  margin: 0;
  font-size: 12px;
  color: var(--bbs-ink-muted);
}

/* 索引维护:重建/清空按钮并排,窄屏自动换行 */
.bbs-vec-index-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}

/* 重写:INTENT 高亮 + Q 列表 */
.bbs-dbg-intent {
  display: flex;
  gap: 7px;
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-accent-soft);
  font-size: 12px;
  line-height: 1.6;
}
.bbs-dbg-intent-text {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--bbs-ink);
  word-break: break-word;
}
.bbs-dbg-tag {
  flex: 0 0 auto;
  align-self: flex-start;
  padding: 1px 6px;
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-accent);
  color: var(--bbs-accent-ink);
  font-family: var(--bbs-font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.3px;
}
.bbs-dbg-qlist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bbs-dbg-qitem {
  display: flex;
  gap: 8px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--bbs-ink);
}
.bbs-dbg-qno {
  flex: 0 0 auto;
  min-width: 22px;
  font-family: var(--bbs-font-mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--bbs-accent);
}
.bbs-dbg-qtext {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

/* 命中卡片列表:固定高度内滑动,长列表不把折叠区撑得很长。 */
.bbs-dbg-cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 320px;
  overflow-y: auto;
}
.bbs-dbg-card {
  padding: 8px 10px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius-sm);
  background: var(--bbs-surface-2);
}
.bbs-dbg-card.is-dropped {
  opacity: 0.55;
}
.bbs-dbg-card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
/* 来源 Q 徽标 */
.bbs-dbg-src {
  flex: 0 0 auto;
  min-width: 38px; /* 与楼层号标签等宽,单数 Q 也不至于太窄 */
  text-align: center;
  padding: 1px 7px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent-soft);
  color: var(--bbs-accent);
  font-family: var(--bbs-font-mono);
  font-size: 11px;
  font-weight: 700;
}
/* 来源标记:本聊天楼层号(中性)/ 旧档(描边提示色) */
.bbs-dbg-from {
  flex: 0 0 auto;
  min-width: 38px; /* 楼层号个位数(#5)也不至于太窄,与 Q 标签视觉等宽 */
  text-align: center;
  padding: 1px 7px;
  border-radius: var(--bbs-radius-pill);
  font-family: var(--bbs-font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--bbs-ink-soft);
  background: var(--bbs-surface);
  border: 1px solid var(--bbs-line-strong);
}
.bbs-dbg-from.is-bundle {
  color: var(--bbs-warning);
  background: var(--bbs-warning-soft);
  border-color: transparent;
}
.bbs-dbg-when {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--bbs-ink-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bbs-dbg-num {
  flex: 0 0 auto;
  margin-left: auto;
  font-family: var(--bbs-font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--bbs-ink);
  font-variant-numeric: tabular-nums;
}
/* 分数条:细轨 + 填充;默认强调色,rerank 各档分色 */
.bbs-dbg-bar {
  height: 4px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-line);
  overflow: hidden;
}
.bbs-dbg-bar > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--bbs-accent);
  transition: width var(--bbs-dur) var(--bbs-ease);
}
.bbs-dbg-bar.tier-brief > i {
  background: var(--bbs-ink-soft);
}
.bbs-dbg-bar.tier-drop > i {
  background: var(--bbs-ink-muted);
}
.bbs-dbg-prev {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bbs-ink-muted);
  word-break: break-word;
}
/* 分档徽标:全文(强调实底)/摘要(中性)/丢弃(描边褪色) */
.bbs-dbg-tier {
  flex: 0 0 auto;
  min-width: 32px;
  text-align: center;
  padding: 1px 8px;
  border-radius: var(--bbs-radius-pill);
  font-size: 11px;
  font-weight: 700;
}
.bbs-dbg-tier.is-full {
  color: var(--bbs-accent-ink);
  background: var(--bbs-accent);
}
.bbs-dbg-tier.is-brief {
  color: var(--bbs-ink-soft);
  background: var(--bbs-surface);
  border: 1px solid var(--bbs-line-strong);
}
.bbs-dbg-tier.is-drop {
  color: var(--bbs-ink-muted);
  background: transparent;
  border: 1px solid var(--bbs-line);
}
/* 注入文本框:等宽、限高滚动 */
.bbs-dbg-pre {
  margin: 0;
  padding: 10px 12px;
  max-height: 320px;
  overflow: auto;
  background: var(--bbs-surface-2);
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius-sm);
  font-family: var(--bbs-font-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--bbs-ink);
}

/* —— 自定义提示词列表 —— */
.bbs-prompt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* 整行可点进弹窗编辑;布局沿用渠道列表的观感(描边、hover 显强调色) */
.bbs-prompt-open {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface-2);
  color: var(--bbs-ink);
  font-family: var(--bbs-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbs-dur) var(--bbs-ease), background var(--bbs-dur) var(--bbs-ease);
}
.bbs-prompt-open:hover {
  border-color: var(--bbs-accent);
  background: var(--bbs-surface);
}
.bbs-prompt-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
}
/* 状态药丸:默认 muted,已自定义转金强调 */
.bbs-prompt-state {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: var(--bbs-radius-pill);
  color: var(--bbs-ink-muted);
  background: var(--bbs-surface);
  border: 1px solid var(--bbs-line);
}
.bbs-prompt-state.is-custom {
  color: var(--bbs-accent);
  background: var(--bbs-accent-soft);
  border-color: transparent;
}
.bbs-prompt-edit {
  flex: 0 0 auto;
  font-size: 16px;
  color: var(--bbs-ink-muted);
}
.bbs-prompt-open:hover .bbs-prompt-edit {
  color: var(--bbs-accent);
}

/* —— 提示词弹窗:更宽 + 大文本框 —— */
.bbs-modal-wide {
  max-width: 680px;
}
/* 宏标签条:可横向裹行,每个宏点击插入 */
.bbs-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bbs-macro-tip {
  font-size: 12px;
  color: var(--bbs-ink-muted);
  margin-right: 2px;
}
.bbs-macro {
  padding: 3px 9px;
  border: 1px solid var(--bbs-line-strong);
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-surface-2);
  color: var(--bbs-ink-soft);
  font-family: var(--bbs-font-mono);
  font-size: 12px;
  cursor: pointer;
  transition: color var(--bbs-dur) var(--bbs-ease), border-color var(--bbs-dur) var(--bbs-ease),
    background var(--bbs-dur) var(--bbs-ease);
}
.bbs-macro:hover {
  color: var(--bbs-accent);
  border-color: var(--bbs-accent);
  background: var(--bbs-accent-soft);
}
.bbs-prompt-area {
  resize: vertical;
  min-height: 240px;
  line-height: 1.6;
  font-family: var(--bbs-font-mono);
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

/* —— 自定义清洗标签:输入框 + 添加按钮一行 —— */
.bbs-striptag-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 10px;
}
.bbs-striptag-bar .bbs-input {
  flex: 1;
  min-width: 0;
}
.bbs-striptag-bar .bbs-btn {
  flex: none;
}

/* —— 排除角色:已排除名字以药丸形式平铺,点 × 移出 —— */
.bbs-exclude-chips {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bbs-exclude-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px 4px 11px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent-soft);
  color: var(--bbs-accent);
  font-size: 12px;
  font-weight: 600;
}
.bbs-exclude-chip-name {
  word-break: break-word;
}
.bbs-exclude-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
  opacity: 0.7;
}
.bbs-exclude-chip-x:hover {
  opacity: 1;
  background: oklch(0 0 0 / 0.08);
}

/* 弹窗内角色勾选列表:固定高度内滚动,长名单不撑爆弹窗 */
.bbs-exclude-list {
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 0;
  padding-right: 2px;
}
.bbs-exclude-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px;
  border-radius: var(--bbs-radius-sm);
  cursor: pointer;
}
.bbs-exclude-row:hover {
  background: var(--bbs-surface-2);
}
.bbs-exclude-row-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  color: var(--bbs-ink);
  word-break: break-word;
}
.bbs-exclude-count {
  font-size: 12px;
  color: var(--bbs-ink-muted);
}

/* ============ 移动端:折叠区内部正文整体收一号,与窄屏标题节奏统一 ============ */
@media (max-width: 640px) {
  /* 渠道参数四连:窄屏一行四个每个只剩几十 px,落成 2×2 */
  .bbs-channel-row {
    grid-template-columns: repeat(2, 1fr);
  }
  .bbs-field-label,
  .bbs-channel-item-name {
    font-size: 13px;
  }
  .bbs-prompt-name {
    font-size: 12px;
  }
  .bbs-field-hint,
  .bbs-channel-item-model {
    font-size: 11px;
  }
  .bbs-seg {
    font-size: 12px;
  }
  /* 渠道弹窗底部:测试按钮窄屏只显短版「测试」,PC 显完整「测试渠道」 */
  .bbs-btn-label-full {
    display: none;
  }
  .bbs-btn-label-short {
    display: inline;
  }
  .bbs-data-export {
    align-items: stretch;
    flex-direction: column;
  }
  .bbs-data-export .bbs-btn {
    justify-content: center;
    width: 100%;
  }
}
</style>
