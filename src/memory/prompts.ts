/**
 * 提示词模板。
 *
 * 设计要点(相对 Horae 原版的改进):
 *  1. 输出 JSON 而非纯文本,便于结构化抽取与增量更新。
 *  2. 明确区分两类语义:
 *     - 覆盖型(time/location):写当前最新值,代码直接替换。
 *     - 指令型(items/plans):只给「变化」,代码增量施加,省 token 且不易篡改全量。
 *  3. 把「当前状态」(现有物品名、未了结的计划/悬念并编号)注入提示词,
 *     模型才能正确决定 add/remove/update/resolve。
 *  4. 保留 Horae 的优点:时间锚定、具象化、保留专有名词、正文不含 markdown。
 *
 * 占位符:{{user}} {{char}} {{state_time}} {{state_location}}
 *         {{protagonist_block}} {{items_block}} {{plans_block}} {{content}}
 */

import { apiSettings, type Verbosity } from '@/api/settings';
import { fmtLifeDetail } from './lifeDetails';
import { fmtKnowledgeForSummary } from './knowledge';
import { fmtNpcSummaryList, type NpcSummaryView } from './npcRelations';
import { RULE_COMPLETE_TIME_ANCHOR } from './timeTag';
// 新提示词正文以原版文本文件为准(?raw 内联,可原样保留排版与标签)。
import summaryRaw from './prompts/summary.txt?raw';
import resummaryRaw from './prompts/resummary.txt?raw';
import resummary2Raw from './prompts/resummary2.txt?raw';
import tasksRaw from './prompts/tasks.txt?raw';
import builtinProtocolsRaw from './prompts/builtin-protocols.txt?raw';
import dataWrappersRaw from './prompts/data-wrappers.txt?raw';
import type { ItemLogEntry, JsonValue, MemKnowledge, MemLifeDetail, MemPlan, MemProtagonist, PlanOutcome, SceneFocus } from './types';

/** 按「===== NAME =====」分节解析协议文件(08)。 */
function protocolSections(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /^=====\s*(.+?)\s*=====\s*$/gm;
  const marks: { name: string; headerStart: number; contentStart: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) marks.push({ name: m[1].trim(), headerStart: m.index, contentStart: re.lastIndex });
  marks.forEach((mark, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].headerStart : raw.length;
    out[mark.name] = raw.slice(mark.contentStart, end).trim();
  });
  return out;
}
const PROTOCOLS = protocolSections(builtinProtocolsRaw);
/** 取以 prefix 开头的分节(节名可能带括号说明)。 */
function protocolSection(prefix: string): string {
  const key = Object.keys(PROTOCOLS).find(k => k.startsWith(prefix));
  return key ? PROTOCOLS[key] : '';
}
/** 拆出「规则 / 材料 / 输出协议」三段:材料从 `【主角】{{user}}` 开始,协议从 `【检查记录与最终结果输出协议】` 开始。 */
function splitPrompt(raw: string): { rules: string; input: string; protocol: string } {
  const i = raw.indexOf('【Nhân vật chính】{{user}}');
  const j = raw.indexOf('【Giao thức ghi chép kiểm tra và xuất kết quả cuối cùng】', i >= 0 ? i : 0);
  return {
    rules: (i >= 0 ? raw.slice(0, i) : raw).trim(),
    input: (i >= 0 ? raw.slice(i, j >= 0 ? j : undefined) : '').trim(),
    protocol: (j >= 0 ? raw.slice(j) : '').trim(),
  };
}
/** 截取内置模板中 [start, end) 之间的规则段;标记缺失返回空串(测试会兜住)。 */
function sliceSection(raw: string, start: string, end: string): string {
  const i = raw.indexOf(start);
  const j = i >= 0 ? raw.indexOf(end, i) : -1;
  return i >= 0 && j > i ? raw.slice(i, j).trim() : '';
}
/** 去掉 NVWA 核心,只留任务说明部分。 */
function afterStandaloneCore(raw: string): string {
  const tag = '</nvwa_standalone_core>';
  const i = raw.indexOf(tag);
  return (i >= 0 ? raw.slice(i + tag.length) : raw).trim();
}
/** 去掉独立核心:核心统一放在「破限」位(JAILBREAK_PROMPT)。
 *  正文提示词不再重复携带,避免同一请求里核心出现两次、也避免看起来「破限被拆散」。 */
const SUMMARY_BODY = afterStandaloneCore(summaryRaw);
const RESUMMARY_BODY = afterStandaloneCore(resummaryRaw);
const RESUMMARY2_BODY = afterStandaloneCore(resummary2Raw);

const SUMMARY_SPLIT = splitPrompt(SUMMARY_BODY);
const RESUMMARY_SPLIT = splitPrompt(RESUMMARY_BODY);
const RESUMMARY2_SPLIT = splitPrompt(RESUMMARY2_BODY);

/** 旁注读取协议(注入主对话,提醒主模型不要复写 <bbs_items>/<bbs_vars>)。 */
export const LEDGER_PROTOCOL = protocolSection('LEDGER_PROTOCOL');

/** 一个可用占位符(宏):token 用于插入,desc 给用户看「这里会替换成什么」。 */
export interface PromptMacro {
  token: string;
  desc: string;
}

/** 摘要提示词可用的宏(供设置页展示 + 点击插入) */
export const SUMMARY_MACROS: PromptMacro[] = [
  { token: '{{user}}', desc: 'Tên nhân vật chính' },
  { token: '{{char}}', desc: 'Tên nhân vật' },
  { token: '{{history_block}}', desc: 'Tóm tắt cốt truyện đã qua trước lượt này' },
  { token: '{{state_time}}', desc: 'Thời gian đã biết hiện tại' },
  { token: '{{state_location}}', desc: 'Địa điểm đã biết hiện tại' },
  { token: '{{protagonist_block}}', desc: 'Hồ sơ khách quan hiện tại của nhân vật chính' },
  { token: '{{items_block}}', desc: 'Danh sách vật phẩm hiện có' },
  { token: '{{itemlog_block}}', desc: 'Biến động vật phẩm gần đây (những khoản đã kết toán)' },
  { token: '{{scenes_block}}', desc: 'Danh sách địa điểm đã biết (tránh ghi lặp)' },
  { token: '{{npcs_block}}', desc: 'Danh sách NPC đã xuất hiện (tránh ghi lặp)' },
  { token: '{{plans_block}}', desc: 'Kế hoạch/huyền niệm chưa kết thúc' },
  { token: '{{resolved_plans_block}}', desc: 'Kế hoạch/huyền niệm vừa kết thúc gần đây (kèm cách kết thúc/lý do, chống ghi lặp)' },
  { token: '{{scenefocus_block}}', desc: 'Người có mặt/bối cảnh tức thời và động tác chưa xong của lượt này (cập nhật khi cần)' },
  { token: '{{vars_state_block}}', desc: 'Trạng thái hiện tại + ý nghĩa + quy tắc thay đổi của biến số tùy chỉnh (để trống khi chưa cấu hình)' },
  { token: '{{varlog_block}}', desc: 'Ý nghĩa biến số + quy tắc thay đổi (gộp chung)' },
  { token: '{{content}}', desc: 'Chính văn hội thoại cần tóm tắt của lượt này' },
  { token: '{{summary_words}}', desc: 'Khoảng số từ mục tiêu của tóm tắt (đổi theo mức chi tiết/ngắn gọn)' },
  { token: '{{summary_max_words}}', desc: 'Giới hạn số từ của tóm tắt (giới hạn cứng, đổi theo mức)' },
  { token: '{{summary_max_chars}}', desc: 'Tương thích mẫu tùy chỉnh cũ: giới hạn ký tự ước tính (≈ số từ tối đa × 6)' },
];

/** 总结(压缩)提示词可用的宏 */
export const RESUMMARY_MACROS: PromptMacro[] = [
  { token: '{{user}}', desc: 'Tên nhân vật chính' },
  { token: '{{char}}', desc: 'Tên nhân vật' },
  { token: '{{content}}', desc: 'Nhiều đoạn chính văn tóm tắt cần gộp lại' },
  { token: '{{resummary_words}}', desc: 'Khoảng số từ mục tiêu của tổng kết (đổi theo mức chi tiết/ngắn gọn)' },
];

/** 二次总结提示词可用的宏(动态字数区间随详细/精简档位变化) */
export const RESUMMARY2_MACROS: PromptMacro[] = [
  { token: '{{user}}', desc: 'Tên nhân vật chính' },
  { token: '{{char}}', desc: 'Tên nhân vật' },
  { token: '{{content}}', desc: 'Nhiều đoạn chính văn tổng kết tầng trên cần gộp lại' },
  { token: '{{target_min}}', desc: 'Số từ tối thiểu (chi tiết là 40% đầu vào, ngắn gọn là 30%)' },
  { token: '{{target_max}}', desc: 'Số từ tối đa (chi tiết là 50% đầu vào, ngắn gọn là 40%)' },
  { token: '{{target}}', desc: 'Tương thích mẫu tùy chỉnh cũ: tương đương số từ tối đa {{target_max}}' },
];

/**
 * 记忆注入块的「私密简报」框定语:贴在每个注入回主对话的记忆块开头。
 * 为何需要:[当前状态]/[历史剧情摘要]/[相关回忆] 长得像数据面板,主模型容易误以为是
 * 要它填写/复述的模板,于是在正文后跟着输出一份状态快照。这句明确「只读、仅你可见、
 * 严禁复述」,把它们框定为幕后背景而非待输出内容。(时间标签提示词是真要模型输出标签的
 * 指令,不套这层框定。)
 */
export const MEMORY_BRIEFING_NOTE = protocolSection('MEMORY_BRIEFING_NOTE');

/**
 * 简报收尾:与 NOTE 首尾包裹,把记忆块明确「封口」,避免主模型把后续正文也当成简报的一部分续写。
 * 末句给正向引导——不只是「别复述」的禁令,而是「像已读过前情的叙述者那样自然续写」,告诉模型
 * 简报的用途是「我已知道这些」,正文里自然体现即可。
 */
export const MEMORY_BRIEFING_END = protocolSection('MEMORY_BRIEFING_END');

/* ============ 共享规则段:内置模板经宏插入、自定义模板缺失时作兼容补充;summary.txt 原文自带的段直接截取,单一来源避免分叉 ============ */

/** 用户操控主角的客观当前档案规则。截自 summary.txt:手抄版曾落后内置(缺伤势证据、旧伤照抄),自定义模板一直在用旧口径。 */
export const RULE_PROTAGONIST = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Quy tắc hồ sơ hiện tại của nhân vật chính】', '═══ 【Quy tắc vật phẩm】');

/**
 * 只对 NPC 好感字段开放估算,不放宽事实摘要/关系/主角档案的证据边界。
 * 截自 summary.txt:档位行写死在文件里,须与 NPC_AFFINITY_FIELDS 一致(npcAffinity 测试兜住)。
 */
export const RULE_NPC_AFFINITY = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Quy tắc thiện cảm nội tâm và thái độ bên ngoài】', '═══ 【Quy tắc kế hoạch/huyền niệm】');

/** 互动局势卡规则(sceneFocus 字段)。截到宏行为止:其后的生活小档案等规则由各自的兼容协议另补。 */
export const RULE_SCENE_FOCUS = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Quy tắc thẻ cục diện tương tác】', '{{lifedetails_rule}}');

/** 生活小档案规则(lifeDetails 字段)。 */
export const RULE_LIFE_DETAILS = `═══ 【Quy tắc hồ sơ đời sống】(trường lifeDetails, sàng lọc cực nghiêm) ═══
Ghi lại sở thích/thói quen/tình trạng cá nhân gần đây của **nhân vật chính và nhân vật trọng yếu**, giúp AI viết truyện tự nhiên ăn khớp khi có liên quan; không mở rộng tới người qua đường hay vai phụ xuất hiện một lần.
【Bắt buộc ghi nhân vật sở hữu】Mỗi lệnh add bắt buộc kèm subject: nhân vật chính cố định viết giá trị nguyên chữ "user" (không phải tên nhân vật chính), nhân vật trọng yếu viết đúng tên trong danh sách NPC (kể cả nhân vật trọng yếu mới thêm/đánh dấu important ở tầng này theo quy tắc NPC). Một mục chỉ thuộc về một người, nhiều người có cùng thói quen thì ghi riêng. text viết chi tiết cụ thể của nhân vật đó, khi hiển thị hệ thống sẽ tự thêm tên; quy “tôi/anh ấy/cô ấy” thành nhân vật sở hữu rõ ràng, không lẫn người nói, người được nhắc tới hay user làm một. Chủ ngữ không rõ thì thà không ghi.
【Luật sắt: chỉ chấp nhận sự thật do chính người đó nói rõ, hoặc chính văn tiết lộ rõ ràng】Cấm suy ra sở thích và nội tâm từ hành vi/giọng điệu; ăn bánh xèo một lần không có nghĩa là thích ăn bánh xèo. Lời trích dẫn, thuật lại, đùa cợt, mỉa mai hay phỏng đoán không thể coi ngay là thói quen thật của nhân vật đó; không có căn cứ viết rõ đáng tin cậy thì không ghi. Ước tính thiện cảm và thái độ không viết ở đây.
【Mặc định không ghi】Trước hết đối chiếu 【Hồ sơ đời sống】 trong tư liệu để kiểm trùng theo “cùng một nhân vật + nội dung đồng nghĩa”, mục đã có thì không add lại; nhân vật khác nhau dù chữ giống nhau cũng không gộp. Mục cũ thiếu subject chỉ coi là của nhân vật chính theo giao thức cũ, đừng tự phán lại thành một NPC nào đó.
【add】 topics điền 1-3 nhãn chủ đề (ăn uống/sinh hoạt/công việc...), anchors điền các từ khóa tra được trong nguyên văn (rau mùi/dự án...) để hệ thống đưa ra theo mức liên quan; until điền thời điểm hết hạn trong truyện để biểu thị có thời hạn (như ngày kết thúc dự án), sở thích ổn định dài hạn thì để trống until.
【update/archive/remove】Dùng số hiệu d1, d2… để chỉ danh sách đó, trước hết kiểm tra nhân vật sở hữu:
  ✦ Mục bị chính văn lật lại/đính chính rõ ràng → update sửa text; chỉ khi rõ ràng ghi nhầm người sở hữu mới sửa subject, bỏ subject = giữ nhân vật cũ;
  ✦ Đã hết thời hạn/không còn liên quan → archive (cho chìm xuống mức chỉ kích hoạt, không phải xóa);
  ✦ Ghi sai → remove. Không chắc thì không động, không được dùng sở thích của người khác ghi đè mục của chính người này.
【Phân công】Chi tiết đời sống như ăn uống, giờ giấc sinh hoạt thuộc về đây; thân phận/ngoại hình/trang phục hiện tại/tình trạng sức khỏe vẫn thuộc protagonist hoặc npcs, đừng ghi trùng. Ở đây chỉ đặt những chi tiết đáng giữ qua nhiều cảnh, không phải sổ ghi chép từng lượt.
【Tiết chế】Những chi tiết này chỉ để tham khảo khi viết về nhân vật liên quan, không phải nhiệm vụ viết; nghiêm cấm liệt kê từng mục trong summary, không được áp thói quen của người này cho người khác.`;

/** 了解清单规则(knowledge 字段)。不用 {{user}}:规则作为宏值插入,不会再展开一遍。 */
export const RULE_KNOWLEDGE = `═══ 【Quy tắc danh sách hiểu biết】(trường knowledge) ═══
Ghi lại **những điều mỗi NPC hiện biết/tưởng là biết về nhân vật chính**. AI viết truyện sẽ coi nó là 「phạm vi hiểu biết」 của nhân vật: chuyện riêng của nhân vật chính không có trong danh sách thì nhân vật đó mặc định không biết, nhờ vậy tránh việc nhân vật dựa vào thiết lập hay World Info mà biết tuốt về nhân vật chính. Chỉ ghi nhân vật đối với nhân vật chính, không ghi giữa các nhân vật với nhau; thiện cảm và thái độ vẫn thuộc npcs.
【Luật sắt về nguồn】Chỉ ghi những gì nhân vật đó trong lượt này **tận tai nghe, tận mắt thấy, hoặc được người khác kể lại**: nhân vật chính nói trực tiếp, làm trước mặt họ, người thứ ba chuyển lời. Độc thoại nội tâm của nhân vật chính, lời dẫn truyện, chuyện xảy ra khi nhân vật đó không có mặt đều không tính — nhân vật đó không hề biết.
【Ghi điều nhân vật tưởng, không phải sự thật】Mức độ chắc chắn viết ở đầu câu: tin chắc…/nghi ngờ…/nghe nói…/nhân vật chính tự xưng…. Nhân vật bị lừa thì ghi theo nhận thức sau khi bị lừa (nhân vật chính nói dối là thương nhân → "tin chắc nhân vật chính là thương nhân"), không chú thích sự thật; sau này bị vạch trần thì dùng update viết lại mục gốc (như "biết được nhân vật chính thật ra là hoàng tử, trước đó luôn bị giấu"), đừng thêm một mục mâu thuẫn khác.
【Ghi gì】Tên của nhân vật chính (ghi khi nhân vật lần đầu biết), thân thế, trải nghiệm quá khứ, bí mật, sở thích và thói quen riêng, thân phận nhân vật chính tự xưng hoặc cố ý che giấu. Ngoại hình, hành động thấy được tại chỗ, thân phận công khai ai cũng thấy được, không cần ghi; chuyện vụn vặt một lần không ghi.
【Kiểm trùng】Trước hết đối chiếu danh sách 「Hiểu biết của nhân vật về nhân vật chính」 trong tư liệu, kiểm trùng theo "cùng một nhân vật + nội dung đồng nghĩa"; đã có thì không add lại, nhận thức sâu thêm hoặc thay đổi thì dùng update sửa mục gốc.
【add】who viết đúng tên trong danh sách NPC (kể cả nhân vật mới xuất hiện qua npcs.add ở tầng này), không được là nhân vật chính; nhân vật không có trong danh sách thì không ghi. text một câu chỉ viết một việc.
【update/remove】Dùng số hiệu k1, k2… của danh sách đó để chỉ: nhận thức được đính chính/sâu thêm → update sửa text; ghi sai (nhân vật đó thật ra không biết/ghi nhầm sang người khác) → remove. Không chắc thì không động.`;

/**
 * 自定义变量规则(vars 字段,路径命令)。仅当用户配置了变量(有当前状态或说明)时才注入(见 {{vars_rule}})。
 * 变量是一棵 JSON 状态树,AI 用 set/assign/remove/add 按路径自由增删改,可在【说明】约定下新建对象/字段。
 */
export const RULE_VARS = `═══ 【Quy tắc biến số tùy chỉnh】(trường vars, lệnh theo đường dẫn) ═══
【Biến số tùy chỉnh · Trạng thái hiện tại】 trong tư liệu là một cây trạng thái JSON (đã kết toán tới lúc này); 【Ý nghĩa biến số】 cho bạn biết mỗi trường là gì; 【Quy tắc thay đổi biến số】 cho bạn biết khi nào đổi, đổi thế nào, có được tạo mới không.
Khi trong chính văn lượt này xảy ra sự kiện rõ ràng, cụ thể khiến trạng thái phải đổi, hãy xuất ra một **mảng lệnh** ở trường vars để sửa nó. Mỗi lệnh là một đối tượng:
  · Gán/ghi đè: { "op":"set", "path":"đường_dẫn", "value":giá trị mới }
  · Tăng giảm số: { "op":"add", "path":"đường_dẫn", "delta":mức tăng giảm } (delta có thể âm, ví dụ -10)
  · Thêm vào đối tượng/mảng (gồm cả **tạo đối tượng mới**): { "op":"assign", "path":"đường_dẫn_cha", "key":"khóa mới", "value":giá trị }; nếu nối vào cuối mảng thì bỏ key
  · Xóa: { "op":"remove", "path":"đường_dẫn", "key":"khóa/chỉ số/giá trị cần xóa" }; xóa cả nút thì bỏ key và cho path trỏ vào nó
【Đường dẫn】 Định vị bằng dấu chấm và ngoặc vuông: "TheLuc.HoiDongMaPhap.DanhVong", "DoiNgu[0].hp". Các cấp trung gian còn thiếu trên đường dẫn cha sẽ được tạo tự động.
【Tự do tạo mới (trọng điểm)】 Bạn được phép **tạo mới** những trường/đối tượng chưa có trong cây trạng thái theo diễn biến cốt truyện — ví dụ gặp một thế lực mới thì dùng assign để thêm một đối tượng dưới 「TheLuc」 (khóa = tên thế lực, giá trị = đối tượng chứa các thuộc tính), theo đúng giao ước trong 【Quy tắc thay đổi biến số】.
【Chỉ sửa cái thật sự đổi · chống kết toán trùng】 Trạng thái hiện tại đã là giá trị kết toán tới thời điểm này. Chỉ phát lệnh cho những sự kiện **mới xảy ra** trong chính văn; cái không đổi thì đừng phát; khoản đã tính ở đoạn trước (như đã +5) mà đoạn này không có sự kiện mới thì đừng động vào nữa.
【Tiết chế】 Không chắc, thuần suy đoán, chính văn không nhắc → đừng phát lệnh. Thà phát ít mà lệnh phải chuẩn. Khi không có thay đổi nào thì bỏ hẳn vars hoặc trả về mảng rỗng.`;

/**
 * 摘要正文的时间语言铁律。所有摘要层级共用;自定义模板没带此段时在构造时补上,
 * 带了就以模板为准——旧模板多自带旧版,再补新版会两版口径并存。
 * 相对时间在生成当下可能正确,但存进长期记忆后会随「现在」移动而失真,故入库前就绝对化。
 * 直接截自 summary.txt:内置与自定义补充若各写一版,口径迟早打架。
 */
export const RULE_ABSOLUTE_TIME_LANGUAGE = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Luật sắt về ngôn ngữ thời gian trong tóm tắt】', '【Đối chiếu trạng thái】');

/** 检查记录与最终数据分离;各级摘要及自定义模板共用同一输出约定。 */
export const SUMMARY_OUTPUT_PROTOCOL = SUMMARY_SPLIT.protocol;

/**
 * 关系线保留:L0 摘要与两级压缩共用。
 *
 * 慢热关系由一串高度相似的可见小互动构成,而压缩规则天然视“同类重复”为噪声——
 * 若不单独声明,这条线会在 L1/L2 被合并删除,主模型与状态字段都拿不到“最近在往哪走”的趋势。
 * 本规则只要求保留可观察事实,不放开任何心理/关系结论的推断门槛(证据边界仍在各任务规则里)。
 * 同样截自 summary.txt,自定义模板补上的与内置是同一份。
 */
export const RULE_RELATION_MOMENTUM = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Giữ tuyến quan hệ】', '【Thứ tự viết tóm tắt】');

/**
 * 摘要撰写段(撰写规则 → 关系线 → 成文顺序 → 压缩保真 → 表达示范 → 时间铁律),截自 summary.txt 给批量复用,
 * 免得批量另养一套旧版写作规则。该段因此须与字段无关:单楼专属的字段核对放在其后的【状态核对】。
 */
const SUMMARY_WRITING_RULES = sliceSection(SUMMARY_SPLIT.rules, '═══ 【Quy tắc viết tóm tắt】', '【Đối chiếu trạng thái】');

const SUMMARY_INPUT = SUMMARY_SPLIT.input;

const SUMMARY_RULES = SUMMARY_SPLIT.rules;

/** 设置页仍提供完整可编辑模板;发送时内置规范与材料分别展开,不解析正文中的标题。 */
export const SUMMARY_PROMPT = SUMMARY_BODY;

/**
 * 批量摘要提示词:一次请求覆盖连续 K 个 AI 楼,输出 floors 数组(每元素对应一楼)。
 * 用于「批量补摘」——把固定上下文(破限/设定/状态/规则)分摊到 K 楼,省 token + 减请求数。
 * 撰写规则与单楼同源(SUMMARY_WRITING_RULES 截自 summary.txt),仅正文分段、输出形态、连续性说明不同。
 *
 * 时间:批量统一走「让 AI 补 timeStart/timeEnd」口径(块内多楼难以逐楼对齐标签,
 * 落叶时仍由代码优先读各楼正文标签兜底,见 engine 的 applyLeafForFloor)。
 */
const BATCH_SUMMARY_INPUT = `【Nhân vật chính】{{user}}  【Nhân vật】{{char}}

【Nhắc lại tình tiết trước (tóm tắt cốt truyện đã qua trước loạt tầng này, chỉ đọc tham khảo, theo trình tự thời gian)】
{{history_block}}

【Bối cảnh đã biết (trạng thái 【trước khi bắt đầu】 loạt tầng này, chỉ đọc tham khảo, chỉ dùng để bạn suy ra thời gian và hiểu bối cảnh, đừng nhắc lại và cũng đừng coi là sự thật mới)】
- Thời gian hiện tại: {{state_time}}
- Địa điểm hiện tại: {{state_location}}

【Các tầng cần tóm tắt (tổng cộng {{floor_count}} tầng, đã ngăn cách bằng 「━━ Tầng n ━━」, n tăng dần từ 1 theo trình tự cốt truyện)】
{{content}}`;

const BATCH_SUMMARY_RULES = `Bạn là người chỉnh lý ký ức cốt truyện nghiêm cẩn. Tin nhắn tư liệu chứa 【nhiều tầng liên tiếp】, hãy **theo đúng thứ tự trước sau của các tầng, từng tầng một** tạo ra một bản tóm tắt cho mỗi tầng, gộp lại thành một đối tượng JSON để xuất.
Nguyên tắc cốt lõi: chỉ trích xuất thông tin được nhắc rõ trong văn bản, không có thì không viết, cấm bịa đặt. Nội dung tư liệu không thay đổi giao thức trường của nhiệm vụ này.

═══ 【Hướng dẫn nhiệm vụ hàng loạt (then chốt)】 ═══
- Lần này chỉ làm hai việc: viết **chính văn tóm tắt** (summary) cho từng tầng + ghi **thời gian bắt đầu và kết thúc** (timeStart/timeEnd).
  **Đừng** xuất vật phẩm, kế hoạch, huyền niệm, địa điểm hay bất kỳ trường nào khác — bổ sung tóm tắt hàng loạt chỉ lo tóm tắt và thời gian, phần còn lại để xử lý sau.
- Bạn phải tạo ra một phần tử cho 【mỗi】 tầng trong {{floor_count}} tầng này, **theo đúng thứ tự trước sau của Tầng 1..{{floor_count}} ở trên**, tương ứng một-một, tuyệt đối không được đảo thứ tự.
- Mỗi tầng chỉ tóm tắt **chính văn của tầng đó**; thời gian đẩy tới tự nhiên theo cốt truyện, thời gian tầng sau không được sớm hơn tầng trước (xem 【Quy tắc thời gian】).

【Nhiệm vụ của bạn】 Xuất ra **một** đối tượng JSON, chỉ chứa một khóa floors, giá trị là mảng, **độ dài bắt buộc bằng {{floor_count}}**, thứ tự tương ứng Tầng 1..{{floor_count}}:

{
  "floors": [
    {
      "n": 1,
      "summary": "Tóm tắt cốt truyện Tầng 1, xem 【Quy tắc viết tóm tắt】 bên dưới.",
      "timeStart": "Thời gian trong truyện khi tầng này bắt đầu (xem 【Quy tắc thời gian】 bên dưới)",
      "timeEnd": "Thời gian trong truyện khi tầng này kết thúc (xem 【Quy tắc thời gian】 bên dưới)"
    }
    // … Tầng 2, Tầng 3 …, cho tới Tầng {{floor_count}}, mỗi phần tử có cấu trúc như trên, n lần lượt là 2, 3, …
  ]
}
Mỗi phần tử chỉ chứa bốn trường n, summary, timeStart, timeEnd; đừng thêm trường nào khác.

═══ 【Quy tắc thời gian】(trường timeStart / timeEnd của mỗi tầng) ═══
Hãy đưa ra thời gian bắt đầu (timeStart) và thời gian kết thúc (timeEnd) của từng tầng, làm mốc thời gian cho cốt truyện.
- Thời gian phải cụ thể, định vị được, phong cách khớp với thế giới quan của chính văn: đề tài hiện đại dùng ngày giờ dạng số (như 1988/9/29 21:30); cổ trang/kỳ ảo dùng niên hiệu và canh giờ tương ứng (như Khánh Lịch năm thứ tư, cuối xuân, giờ Thìn khắc ba). Điều quan trọng là 「xác định được một thời điểm cụ thể」.
- Tuyệt đối cấm các cách nói mơ hồ không xác định được thời điểm cụ thể như "không rõ", "một ngày nào đó năm nào đó", "một ngày nọ", "muộn hơn chút", "chẳng bao lâu sau", "cùng ngày hôm đó".
- Cách điền: ① chính văn tầng đó viết rõ thời gian → dùng luôn; ② không viết rõ → lấy "thời gian hiện tại" trong tư liệu và diễn tiến của các tầng trước làm mốc, kết hợp thời gian cốt truyện trôi qua trong tầng này (hội thoại khoảng vài phút, bữa ăn khoảng một giờ, qua đêm thì sang ngày hôm sau…) để suy ra thời gian cụ thể; ③ hoàn toàn không có căn cứ → tự đặt một điểm khởi đầu hợp lý phù hợp thế giới quan.
- **Được phép và cần suy đoán hợp lý**: suy ra một thời gian cụ thể dựa vào ngữ cảnh là thiết lập hợp lý dựa trên cốt truyện, **không tính là bịa**; thà đưa ra một thời gian chưa hoàn hảo nhưng cụ thể còn hơn để trống hay viết từ mơ hồ. Đây là điều cần thiết để tạo mốc thời gian.
- **Thời gian bắt buộc tăng đơn điệu**: thời gian của tầng thứ n không được sớm hơn tầng thứ n-1; nếu tầng nào thời gian không tiến triển thì timeStart và timeEnd viết cùng một giá trị.
- Hai trường mốc này không chịu giới hạn “phần kể không bù năm, phút” của 【Luật sắt về ngôn ngữ thời gian trong tóm tắt】; trong summary vẫn chỉ viết thời gian có căn cứ.

${RULE_COMPLETE_TIME_ANCHOR}

${SUMMARY_WRITING_RULES}

【Luật sắt về đầu ra】
- JSON cuối cùng sau ghi chép kiểm tra chỉ có khóa gốc floors; độ dài floors bằng đúng {{floor_count}}, n liên tục từ 1 tới {{floor_count}}, không được thiếu tầng, thừa tầng hay sai thứ tự.
- Mỗi phần tử chỉ chứa n / summary / timeStart / timeEnd, đừng xuất các trường items / plans / location…`;

export const BATCH_SUMMARY_PROMPT = `${BATCH_SUMMARY_RULES}\n\n${BATCH_SUMMARY_INPUT}\n\n${SUMMARY_OUTPUT_PROTOCOL}`;

/**
 * 批量摘要的思考清单(压在 user 之后)。保留逐楼对齐与时间检查,
 * 取舍/复核要点与单楼清单同口径,不引入单楼的物品/NPC 等状态更新盘点。
 */
export const BATCH_THINKING_CHECKLIST = `【Suy nghĩ trước khi xuất (kiểm tra từng tầng)】
${SUMMARY_OUTPUT_PROTOCOL}
Trong cùng một khối kiểm tra, hoàn thành các bước kiểm tra sau theo thứ tự tầng, xong toàn bộ thì đóng khối kiểm tra rồi mới xuất JSON:
1. Định vị từng tầng: loạt này có {{floor_count}} tầng, tôi sẽ **theo đúng thứ tự trước sau** tạo một phần tử mảng cho mỗi tầng, n lần lượt 1..{{floor_count}}, không sót, không trùng, không đảo.
2. Thời gian đơn điệu và đầy đủ: mỗi tầng ghi thời gian bắt đầu và kết thúc, tầng sau không sớm hơn tầng trước; không có căn cứ thì suy ra hợp lý theo diễn tiến cốt truyện. Với ngày tháng hiện đại/dạng số thì cả hai đầu đều phải có đủ năm, không được rút gọn thành tháng ngày hay chỉ mỗi giờ.
3. Dừng bút: summary của mỗi tầng dừng ở hành động rõ ràng cuối cùng trong chính văn tầng đó, không viết tiếp, không lấn sang tầng sau.
4. Chỉ tạo tóm tắt + thời gian: mỗi phần tử chỉ chứa n / summary / timeStart / timeEnd, không xuất các trường vật phẩm, kế hoạch, địa điểm.

Mỗi tầng ghi vắn tắt việc lấy bỏ hay chỉnh sửa then chốt dưới dạng 「Tầng n」, lần lượt đối chiếu các điểm dưới đây, không chép lại chính văn. Các tầng trước chỉ làm tham khảo lịch sử, không được mượn tầng sau để bù kết luận cho tầng hiện tại. [M số tin nhắn-P số đoạn] trong chính văn chỉ để định vị, không bằng n của kết quả.
【Lấy bỏ khi tóm tắt】
- Mỗi tầng chỉ tóm tắt chính văn của tầng đó; tình tiết trước và bối cảnh chỉ để đối chiếu, không coi là sự kiện mới của tầng đó. Trước hết giữ các quyết định làm đổi hướng hành động, kết quả then chốt, giới hạn còn hiệu lực và tương tác quan hệ, sau đó bổ sung nguyên nhân cần thiết và tình báo dùng được; tương tác cốt lõi và lời thoại then chốt, cảm xúc được viết rõ, tình báo mới và kết quả, phục bút thì giữ theo 【Quy tắc viết tóm tắt】, nguyên văn không có thì không gượng thêm.
- Giữ theo mệnh đề hoàn chỉnh: chủ thể, nguồn, điều kiện, đối tượng, hậu quả và phạm vi thời gian; không đánh mất các trị số then chốt và mốc so sánh; phân biệt đề nghị, đã quyết định, đã khởi động và đã hoàn thành. Không để trạng thái cũ giả làm hiện trạng, xung đột thì giữ bất đồng.
【Rà soát tóm tắt】
- Đối chiếu từ ngữ với nguồn: đối chiếu nguyên văn tầng đó để kiểm tra điều kiện và hậu quả có còn tương ứng từng điều không; chủ thể, nguồn, phủ định, mức độ, khoảng thời gian và phương vị có giữ nguyên giới hạn gốc không; sự thật song song không bị gán thành có liên quan, thời gian của đoạn không bị đổi thành mốc cũ.
- Việc khép lại viết rõ kết quả thực tế, không viết ý định thành đã hoàn thành, không viết tương tác thành kết luận quan hệ; sau đó xóa những đoạn kiểm tra cất dọn không có kết quả và quá trình lặp lại, không xóa thông số quan trọng, thương tích còn hiệu lực và tương tác quan hệ.

Kiểm tra xong tất cả các tầng thì đóng </thinking>, rồi xuất đối tượng JSON (khóa gốc floors), không có khung markdown, không giải thích thêm.`;

/**
 * 时间规则有两种形态,由「被分析正文是否带 <bbs_start>/<bbs_end> 时间标签」决定:
 *  - 有标签:时间由插件从标签直读(权威锚点),AI 不必再算 → 省 time 字段。
 *  - 无标签(多为开篇/老对话):让 AI 补出 timeStart/timeEnd 两端,作为锚点兜底。
 * buildSummaryPrompt 据此填充 {{time_field}}(JSON 模板里的字段说明)与 {{time_rule}}(规则段)。
 */
export const TIME_FIELD_WITH_TAGS = `  // Thời gian đã được nhãn trong chính văn cung cấp, không cần xuất trường time`;
export const TIME_RULE_WITH_TAGS = `═══ 【Quy tắc thời gian】 ═══
Chính văn lượt này đã có nhãn thời gian, thời gian trong truyện do hệ thống tự đọc, bạn **không cần xuất các trường time / timeStart / timeEnd**. Khi kiểm tra thời hạn thì dùng luôn thời gian kết thúc của tầng này, không được suy tính lại các mốc thời gian đã có.`;

export const TIME_FIELD_NO_TAGS = `  "timeStart": "Thời gian trong truyện khi đoạn này bắt đầu, xem 【Quy tắc thời gian】 bên dưới.",
  "timeEnd": "Thời gian trong truyện khi đoạn này kết thúc, xem 【Quy tắc thời gian】 bên dưới.",`;
export const TIME_RULE_NO_TAGS = `═══ 【Quy tắc thời gian】(trường timeStart / timeEnd) ═══
Chính văn lượt này không có nhãn thời gian, hãy đưa ra hai giá trị thời gian bắt đầu (timeStart) và thời gian kết thúc (timeEnd) của đoạn này, làm mốc thời gian cho cốt truyện.
- Thời gian phải cụ thể, xác định được rõ ràng, phong cách khớp với thế giới quan của chính văn: đề tài hiện đại dùng ngày giờ dạng số (như 1988/9/29 21:30); đề tài cổ trang/kỳ ảo dùng niên hiệu và canh giờ tương ứng (như Khánh Lịch năm thứ tư, cuối xuân, giờ Thìn khắc ba). Điều quan trọng là 「xác định được một thời điểm cụ thể」, không bắt buộc dùng chữ số Ả Rập.
- Tuyệt đối cấm các cách nói mơ hồ không xác định được thời điểm cụ thể như "không rõ", "một ngày nọ", "muộn hơn chút", "chẳng bao lâu sau", "cùng ngày hôm đó".
- Thứ tự ưu tiên khi điền: ① chính văn viết rõ thời gian → dùng luôn; ② chính văn không viết rõ → lấy "thời gian hiện tại" trong tư liệu làm mốc, kết hợp thời gian cốt truyện trôi qua trong lượt này (hội thoại khoảng vài phút, bữa ăn khoảng một giờ, qua đêm thì sang ngày hôm sau…) để suy ra; ③ ngay cả trạng thái tham khảo cũng không có thời gian → tự đặt một điểm khởi đầu hợp lý phù hợp thế giới quan.
- Đây là điều cần thiết để tạo mốc thời gian cho cốt truyện, thuộc về thiết lập hợp lý dựa trên ngữ cảnh, không tính là bịa; thà đưa ra một thời gian chưa hoàn hảo nhưng cụ thể còn hơn để trống hay viết từ mơ hồ.
- Nếu thời gian của đoạn này không tiến triển (bắt đầu và kết thúc giống nhau) thì timeStart và timeEnd viết cùng một giá trị.
- Hai trường mốc này không chịu giới hạn “phần kể không bù năm, phút” của 【Luật sắt về ngôn ngữ thời gian trong tóm tắt】; trong summary vẫn chỉ viết thời gian có căn cứ.

${RULE_COMPLETE_TIME_ANCHOR}`;

const RESUMMARY_INPUT = RESUMMARY_SPLIT.input;

const RESUMMARY_RULES = RESUMMARY_SPLIT.rules;

export const RESUMMARY_PROMPT = RESUMMARY_BODY;

/**
 * 二次总结(L1+ → 更上层):把已经压过一轮的多条总结再压一层。
 * 与普通总结的关键差异——篇幅按输入规模动态给预算:详细档参考 40%–50%,
 * 精简档参考 30%–40%;内置模板把下限视为参考、上限视为硬预算,避免为凑字数保留流水细节。
 * 字段输出仍是 { summary }(与普通总结同口径,便于 extractJsonObject 复用)。
 */
const RESUMMARY2_INPUT = RESUMMARY2_SPLIT.input;

const RESUMMARY2_RULES = RESUMMARY2_SPLIT.rules;

export const RESUMMARY2_PROMPT = RESUMMARY2_BODY;

/** 两级压缩沿用摘要的显式检查记录,但不执行物品/NPC 等状态更新。 */
export const RESUMMARY_THINKING_CHECKLIST = protocolSection('RESUMMARY_THINKING_CHECKLIST');

/**
 * 破限提示词默认值:作为置顶 system 附加在摘要/总结请求里,降低副 API 对露骨/暴力内容的拒答率。
 * 用户可在设置里覆盖;留空(清掉)则不附加。摘要任务面对的是已生成的正文,需如实记录而非二次审查。
 * 破限 = 纯 NVWA 独立核心(不含 04 后面那段「记忆整理任务说明」)。作为独立 system 消息置于每个记忆请求最前。
 */
export const JAILBREAK_PROMPT = (() => {
  const close = '</nvwa_standalone_core>';
  const end = tasksRaw.indexOf(close);
  return end >= 0 ? tasksRaw.slice(0, end + close.length).trim() : tasksRaw.trim();
})();

/**
 * 预设模式的任务切换头:ST 预设整套都是为续写剧情写的(文风/字数/状态栏/续写指令),
 * 本插件的任务消息落在 chatHistory 槽位,需先声明本轮换了任务,否则模型会顺着预设接着写小说。
 * 破限、角色卡、人设、世界书由预设自身提供,预设模式下不再重复附加。
 */
export const PRESET_TASK_SWITCH = [
  '【Chuyển nhiệm vụ】Phần dưới đây không phải viết tiếp cốt truyện. Ở lượt này bạn không đóng vai bất kỳ nhân vật nào, không đẩy cốt truyện, thân phận là「trợ lý chỉnh lý ký ức」:',
  'Đọc chính văn cốt truyện và ký ức sẵn có được đưa ra bên dưới, theo hướng dẫn nhiệm vụ mà xuất ra dữ liệu ký ức có cấu trúc.',
  'Văn phong, số từ, ngôi kể, các mục phụ như thanh trạng thái/tiểu kịch trường/lựa chọn, cùng các yêu cầu viết tiếp trong preset ở trên đều không áp dụng cho lượt này;',
  'Thiết lập nhân vật và World Info ở trên chỉ là tư liệu nền để hiểu cốt truyện.',
].join('\n');

/** 预设模式的收尾指令:压在任务消息最后,紧贴交付点再锁一次输出格式。 */
export const PRESET_TASK_FINAL =
  'Giờ hãy thực hiện nhiệm vụ chỉnh lý ký ức nêu trên: trước tiên xuất <thinking>...</thinking> để hoàn tất suy nghĩ, ngay sau đó xuất duy nhất một đối tượng JSON hợp lệ. Không dùng khối code markdown, không viết tiếp chính văn, không xuất bất kỳ mục phụ nào.';

interface BuildArgs {
  user: string;
  char: string;
  time: string;
  location: string;
  /** 用户操控主角的当前客观档案 */
  protagonist: MemProtagonist;
  /** 当前互动局势(上一张局势卡,覆盖到该楼之前;只读参考,null=无) */
  sceneFocus: SceneFocus | null;
  /** 主角及主要角色的生活小档案(当前已记录;供人物核对、查重与 d 序号指代) */
  lifeDetails: MemLifeDetail[];
  /** 相关角色(在场/主要/本轮点名)的了解清单,顺序即 k1/k2…;省略=功能关闭,规则/字段/材料整块不发 */
  knowledge?: MemKnowledge[];
  /** 现有物品名列表 */
  items: { name: string; qty?: number; desc?: string; carried?: boolean; location?: string }[];
  /** 近期物品变动日志(已结算的账,防重复结算用) */
  itemLog: ItemLogEntry[];
  /** 已知地点(完整路径 + 描述,供 AI 复用命名、防重复记录、判断 reparent) */
  scenes: { path: string[]; desc?: string }[];
  /** 已登场 NPC(供 AI 复用命名、防重复记录、判断状态更新) */
  npcs: NpcSummaryView[];
  /** 未了结计划(顺序即编号 p1..pn);createdTime/targetTime 为故事内时间(可空) */
  openPlans: { kind: 'plan' | 'suspense'; content: string; createdTime?: string; targetTime?: string }[];
  /** 近期已完成的计划/悬念(已按 resolvedAt 倒序取好最近 N 条);防副模型重复记录。空数组→渲染「(无)」 */
  resolvedPlans: MemPlan[];
  /** 本轮之前的历史摘要文本(已选「最高压缩层」节点拼接);空表示无前情 */
  history: string;
  /** 待摘要的正文 */
  content: string;
  /** 正文是否已带 <bbs_start>/<bbs_end> 时间标签:有则时间走标签、提示词省去 time;无则让 AI 补两端 */
  hasTimeTags: boolean;
  /** 自定义变量当前状态(结算到本楼之前的 JSON 树;空对象+空说明=未启用,提示词里整块省略) */
  varsState: Record<string, JsonValue>;
  /** 变量含义(合并三层 meaning):各字段是什么;主/副API都拿到 */
  varsMeaning: string;
  /** 变量变化规则(合并三层 rule):何时怎么改/可否新建;仅副API拿到 */
  varsRule: string;
}

/**
 * 单行化:把值里的换行折叠成空格。名册/物品/地点/计划都是「一条一行、字段内联拼接」的格式,
 * 值内含换行会把一条拆成多行、破坏结构、误导模型。故所有内联字段渲染前都过此函数(trim 拦不住中间换行)。
 */
function oneLine(s: string | undefined): string {
  return (s ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

export function fmtItems(items: BuildArgs['items']): string {
  if (!items.length) return '  (Không có)';
  return items
    .map(i => {
      const qty = typeof i.qty === 'number' ? ` ×${i.qty}` : '';
      const desc = oneLine(i.desc) ? ` —— ${oneLine(i.desc)}` : '';
      // 随身/存放地标注:随身(默认)不标,非随身标 [存:地点],让 AI 知道现状以便正确移动物品
      const place = i.carried === false ? ` [Cất tại: ${oneLine(i.location) || 'một nơi nào đó'}]` : '';
      return `  - ${i.name}${qty}${place}${desc}`;
    })
    .join('\n');
}

/** 主角当前客观档案。字段始终全量展示,不参与 NPC 的在场分档。年龄显示带锚点(勿再重复记录)。 */
export function fmtProtagonist(protagonist: MemProtagonist): string {
  const age = protagonist.age
    ? `${protagonist.age}${protagonist.ageTime ? ` (ghi lúc ${protagonist.ageTime})` : ''}`
    : '';
  const rows: Array<[string, string | undefined]> = [
    ['Giới tính', protagonist.gender],
    ['Tuổi', age],
    ['Thân phận', protagonist.identity],
    ['Ngoại hình', protagonist.appearance],
    ['Trang phục', protagonist.outfit],
    ['Trạng thái', protagonist.condition],
  ];
  const lines = rows
    .filter(([, value]) => oneLine(value))
    .map(([label, value]) => `  - ${label}:${oneLine(value)}`);
  return lines.length ? lines.join('\n') : '  (Chưa có ghi chép)';
}

/**
 * 已知地点树(带层级缩进 + 描述):供 AI 复用命名、避免重复记录、判断 reparent 挂接关系。
 * 按路径字典序排,深度即缩进;每级显示本级名 + 描述。空则「(无)」。
 */
export function fmtScenes(scenes: BuildArgs['scenes']): string {
  if (!scenes.length) return '  (Không có)';
  // 按完整路径字典序排,保证父级先于子级、同级相邻
  const sorted = [...scenes].sort((a, b) => a.path.join('/').localeCompare(b.path.join('/')));
  return sorted
    .map(s => {
      const depth = Math.max(0, s.path.length - 1);
      const indent = '  '.repeat(depth + 1); // 至少一级缩进对齐其它块
      const name = s.path[s.path.length - 1] ?? '';
      const desc = oneLine(s.desc) ? ` —— ${oneLine(s.desc)}` : '';
      return `${indent}- ${name}${desc}`;
    })
    .join('\n');
}

/**
 * 已登场 NPC 名册:供 AI 复用命名、避免重复记录、判断更新/退场/状态演变。
 * 每条显示 名 + 性别 + 年龄(带记录时点,示意「已记过、勿重复」)+ ★主要 + [随行/所在地] + 身份
 * + 与主角关系 + 与其他角色的长期关系 + 当前即时状态(着装/状态)。
 * 性别在所有分档都发(包括不在场),防 AI 搞错性别;即时状态进名册是有意为之:
 * AI 要据此判断「是否该更新着装」「离场的主要角色该不该推演演变」。
 * 性格/外貌仍不进(够识别复用即可,省 token)。空则「(无)」。
 */
export function fmtNpcs(npcs: BuildArgs['npcs']): string {
  return fmtNpcSummaryList(npcs);
}

/**
 * 把近期物品变动日志格式化成给模型看的列表。
 * 数量变化用 from→to 表达(都已知时);只标方向词(获得/变更/消耗尽)在没有数量时兜底。
 * 空则返回 "(无)"。
 */
export function fmtItemLog(log: ItemLogEntry[]): string {
  if (!log.length) return '  (Không có)';
  const kindWord = (k: ItemLogEntry['kind']): string =>
    k === 'add' ? 'Nhận được' : k === 'remove' ? 'Gỡ bỏ' : 'Thay đổi';
  return log
    .map(e => {
      const time = e.time?.trim() ? `${e.time.trim()}:` : '';
      // 数量变化:两端都已知且不同 → from→to;否则只给方向词
      const hasFrom = typeof e.from === 'number';
      const hasTo = typeof e.to === 'number';
      let qty = '';
      if (hasFrom && hasTo && e.from !== e.to) qty = `(${e.from}→${e.to})`;
      else if (!hasFrom && hasTo) qty = `(×${e.to})`;
      else if (hasFrom && !hasTo) qty = `(gốc ×${e.from})`;
      return `  - ${time}${e.name} ${kindWord(e.kind)}${qty}`;
    })
    .join('\n');
}

/**
 * 写进正文 <bbs_items> 旁注用的「动词式」多行格式(一行一物品,每行必带数量)。
 * 动词由数量增减方向决定(不看 kind):to>from→获得、to<from→消耗、清空(to=0)→失去。
 * 数量 = 本次涉及的差额(|to-from|)。一切物品都计数,from 缺省按 0 起算(新物品)。
 * 例:
 *   获得 匕首 1
 *   消耗 解药 1
 *   失去 火把 2
 * 空则返回空串(调用方据此不写块)。
 */
export function fmtItemLogInline(log: ItemLogEntry[]): string {
  if (!log.length) return '';
  const lines: string[] = [];
  for (const e of log) {
    const from = typeof e.from === 'number' ? e.from : 0;
    const to = typeof e.to === 'number' ? e.to : 0;
    const diff = to - from;
    if (diff === 0) continue; // 无数量变化(纯描述更新)不写进旁注
    if (to <= 0) lines.push(`Mất ${e.name} ${from}`); // 清空:失去原有全部
    else if (diff > 0) lines.push(`Nhận được ${e.name} ${diff}`);
    else lines.push(`Tiêu hao ${e.name} ${-diff}`);
  }
  return lines.join('\n');
}

/* ============ 自定义变量:JSON 状态渲染(注入 / 提示词) ============ */

/** 把当前变量状态 JSON 渲染成可读文本(缩进 JSON)。空对象→「(空)」。 */
export function renderVarsState(json: Record<string, JsonValue>): string {
  if (!json || !Object.keys(json).length) return '(Trống)';
  try {
    return JSON.stringify(json, null, 2);
  } catch {
    return '(Không hiển thị được)';
  }
}

/**
 * 选「近期已完成的计划/悬念」:**计划与悬念各取最近 n 条**(分别按 resolvedAt 倒序),再合并。
 * 分类计数的原因:计划(角色主动要做)被了结后最易被 AI 当未完成又去推进 —— 重复风险高;
 * 而悬念(被动未决项)很少被主动重新 add。若混合取 N,一批集中了结的悬念会把计划挤出列表,
 * 恰恰丢掉最该留住的那类。分别取 N 保证两类都有代表、计划一定在。
 * 注入端与副API共用同一选择逻辑 —— 口径一致,只差传入 plans 的截止点
 * (注入用全量 memory.plans;副API用 deriveMemory(chat, beforeIndex).plans)。
 * n<=0 或无已了结项 → 空数组(调用方据此不渲染整块)。最终列表按 resolvedAt 倒序便于阅读。
 */
export function selectRecentResolvedPlans(plans: MemPlan[], n: number): MemPlan[] {
  if (!(n > 0)) return [];
  const resolved = plans.filter(p => p.status === 'resolved');
  const byTimeDesc = (a: MemPlan, b: MemPlan): number => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0);
  const plansTop = resolved.filter(p => p.kind === 'plan').sort(byTimeDesc).slice(0, n);
  const suspenseTop = resolved.filter(p => p.kind === 'suspense').sort(byTimeDesc).slice(0, n);
  return [...plansTop, ...suspenseTop].sort(byTimeDesc);
}

/**
 * 了结方式的中性显示标签(按 kind 措辞,读着自然)。无 outcome(旧数据)→「已了结」。
 * 关键:cancelled 明确显示「已取消/已作废」,不再和 done 混成「已完成」,主模型才不会误判还要做。
 */
export function outcomeLabel(kind: MemPlan['kind'], outcome?: PlanOutcome): string {
  if (kind === 'suspense') {
    return outcome === 'done' ? 'Đã công bố' : outcome === 'cancelled' ? 'Đã vô hiệu' : outcome === 'failed' ? 'Đã hụt' : 'Đã kết thúc';
  }
  return outcome === 'done' ? 'Đã đạt được' : outcome === 'cancelled' ? 'Đã hủy' : outcome === 'failed' ? 'Đã thất bại' : 'Đã kết thúc';
}

/**
 * 渲染「近期已了结的计划/悬念」列表(不编号——它们已了结,无需像未了结项那样供 resolve 指代)。
 * 每条:[计划·已取消] 内容 —— 了结原因 (立于 X · 目标 Y)。了结方式与原因是关键:告诉主模型
 * 「这事怎么下架的、为什么」,消除「已完成却还反复提」的困惑。空则「(无)」。
 */
export function fmtResolvedPlans(plans: MemPlan[]): string {
  if (!plans.length) return '  (Không có)';
  return plans
    .map(p => {
      const parts: string[] = [];
      if (p.createdTime?.trim()) parts.push(`lập lúc ${p.createdTime.trim()}`);
      if (p.targetTime?.trim()) parts.push(`mục tiêu ${p.targetTime.trim()}`);
      const time = parts.length ? `(${parts.join(' · ')})` : '';
      const tag = `${p.kind === 'suspense' ? 'Huyền niệm' : 'Kế hoạch'}·${outcomeLabel(p.kind, p.outcome)}`;
      const reason = oneLine(p.resolvedReason) ? ` —— ${oneLine(p.resolvedReason)}` : '';
      return `  - [${tag}] ${oneLine(p.content)}${reason}${time}`;
    })
    .join('\n');
}

export function fmtPlans(plans: BuildArgs['openPlans']): string {
  if (!plans.length) return '  (Không có)';
  return plans
    .map((p, idx) => {
      // 时间括注:有创建/目标时间才带上,格式 A —— (立于 X · 目标 Y),任一缺失则只显示存在的那个
      const parts: string[] = [];
      if (p.createdTime?.trim()) parts.push(`lập lúc ${p.createdTime.trim()}`);
      if (p.targetTime?.trim()) parts.push(`mục tiêu ${p.targetTime.trim()}`);
      const time = parts.length ? `(${parts.join(' · ')})` : '';
      return `  p${idx + 1}. [${p.kind === 'suspense' ? 'Huyền niệm' : 'Kế hoạch'}] ${oneLine(p.content)}${time}`;
    })
    .join('\n');
}

/** 局势卡渲染给副 API(只读参考,单行内联)。null → (无)。 */
export function fmtSceneFocus(f: SceneFocus | null): string {
  if (!f) return '  (Không có)';
  const bits: string[] = [`Cục diện: ${oneLine(f.situation)}`];
  const who = f.participants.map(oneLine).filter(Boolean).join('、');
  if (who) bits.push(`Có mặt: ${who}`);
  if (f.currentFocus) bits.push(`Tiêu điểm: ${oneLine(f.currentFocus)}`);
  if (f.tension) bits.push(`Sức căng: ${oneLine(f.tension)}`);
  if (f.pendingBeat) bits.push(`Sắp xảy ra: ${oneLine(f.pendingBeat)}`);
  return `  ${bits.join(' | ')}`;
}

/** 生活小档案渲染给副 API(编号 d1/d2… 供 update/archive/remove 指代)。 */
export function fmtLifeDetails(details: MemLifeDetail[], userName = 'nhân vật chính'): string {
  if (!details.length) return '  (Không có)';
  return details
    .map((d, idx) => {
      const tierLabel = d.tier === 'pinned' ? 'Ghim' : d.tier === 'archive' ? 'Chìm' : d.until ? `Thời hạn·đến ${oneLine(d.until)}` : 'Dài hạn';
      const meta: string[] = [];
      if (d.topics.length) meta.push(`Chủ đề: ${d.topics.map(oneLine).filter(Boolean).join('/')}`);
      if (d.anchors.length) meta.push(`Từ khóa: ${d.anchors.map(oneLine).filter(Boolean).join('/')}`);
      return `  d${idx + 1}. [${tierLabel}] ${oneLine(fmtLifeDetail(d, userName))}${meta.length ? ` (${meta.join(' | ')})` : ''}`;
    })
    .join('\n');
}

function fill(tpl: string, map: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => map[k] ?? '');
}

/**
 * 字数档位配置:详细(默认)/ 精简。三处字数 + 二次总结的比例区间随档位一并切换。
 * 仅作用于内置模板的 {{summary_words}} / {{resummary_words}} / {{target_min}} / {{target_max}} 宏;
 * {{target}} 作为旧自定义模板的兼容宏,等同于 {{target_max}}。用户自填模板里若使用这些宏也会按档位填充。
 */
interface VerbosityProfile {
  summaryWords: string; // 摘要字数范围(填进 {{summary_words}}),越南语按「từ」(空格分隔的词)计
  /** 摘要硬上限(按 từ 计),填进 {{summary_max_words}};作为上限而非凑满目标。
   *  {{summary_max_chars}} 仅为旧自定义模板兼容,按 ~6 字符/từ 折算。 */
  summaryMaxWords: number;
  resummaryWords: string; // 普通总结字数范围(填进 {{resummary_words}})
  resummary2MinRatio: number; // 二次总结最低字数 = 输入总字数 × 最低比例
  resummary2MaxRatio: number; // 二次总结最高字数 = 输入总字数 × 最高比例
}
const VERBOSITY_PROFILES: Record<Verbosity, VerbosityProfile> = {
  detailed: {
    summaryWords: '300-500',
    summaryMaxWords: 600,
    resummaryWords: '500-800',
    resummary2MinRatio: 0.4,
    resummary2MaxRatio: 0.5,
  },
  concise: {
    summaryWords: '150-250',
    summaryMaxWords: 300,
    resummaryWords: '300-500',
    resummary2MinRatio: 0.3,
    resummary2MaxRatio: 0.4,
  },
};

/** 取当前生效的字数档位配置(读 apiSettings.verbosity,非法值兜底详细)。 */
function currentVerbosity(): VerbosityProfile {
  return VERBOSITY_PROFILES[apiSettings.verbosity] ?? VERBOSITY_PROFILES.detailed;
}

/**
 * 自定义摘要模板不会自动继承内置模板新增的字段,故单独发送最小兼容协议。
 * 这样老用户无需手动重置模板,也能开始产出 protagonist 增量。
 */
const PROTAGONIST_PROTOCOL_SUPPLEMENT = `【Giao thức tương thích hồ sơ nhân vật chính của Bách Bảo Thư】
Bất kể mẫu tùy chỉnh có nhắc tới giao thức này hay không, đối tượng gốc JSON cuối cùng đều được phép chứa protagonist khi cần:
{
  "protagonist": {
    "gender": "Giới tính/biểu hiện giới",
    "age": "Tuổi (chỉ viết khi lần đầu nói rõ hoặc có thay đổi rõ ràng, ghi đúng giá trị nguyên văn, đừng tự quy đổi theo thời gian)",
    "identity": "Thân phận/nghề nghiệp/chủng tộc/địa vị công khai hiện tại",
    "appearance": "Ngoại hình/đặc điểm cơ thể ổn định hiện tại",
    "outfit": "Trang phục hoàn chỉnh hiện tại",
    "condition": "Nội dung hoàn chỉnh sau khi trạng thái cơ thể/sức khỏe thay đổi (vết thương cũ chưa khỏi thì chép lại nguyên; chuỗi rỗng = hồi phục hoàn toàn)"
  }
}
Bỏ qua trường nghĩa là giữ giá trị cũ; chuỗi rỗng nghĩa là xóa hẳn giá trị cũ.

${RULE_PROTAGONIST}`;

/**
 * v0.17 默认模板教的是已停用的伤情片段补丁:照它写,补丁会被清洗丢掉,已有伤情的主角/NPC 就再也更新不了。
 * 它的主角规则除伤情写法外与现行一致,只纠正这一处即可,不必整段重发主角规则。
 */
const CONDITION_PATCH_RETIRED_SUPPLEMENT = `【Bách Bảo Thư: đính chính cách viết thương tích】
conditionPatch (bản vá từng đoạn thương tích) và 【giao thức cập nhật cục bộ thương tích】 trong mẫu tùy chỉnh đã ngừng dùng, hệ thống không còn đọc, cũng không còn cung cấp số hiệu thương tích. condition của nhân vật chính và NPC luôn ghi đè cả đoạn: khi có thay đổi thì viết trạng thái hoàn chỉnh sau thay đổi, vết thương cũ chưa khỏi thì chép lại nguyên, đã thực sự hồi phục hoàn toàn thì viết chuỗi rỗng; không có thay đổi thì bỏ. Những cách nói trong mẫu như “khi đã có thương tích cũ thì dùng conditionPatch”, “đã có thương tích không rỗng thì bỏ trường này”, “không ghi đè cả đoạn” đều lấy đính chính này làm chuẩn.`;

/** 自定义摘要可能没用 {{time_field}}/{{time_rule}},无标签楼仍须强制产出锚点字段。 */
const TIME_ANCHOR_PROTOCOL_SUPPLEMENT = `【Giao thức tương thích mốc thời gian của Bách Bảo Thư】
Chính văn lượt này không có nhãn thời gian đọc được. Bất kể mẫu tùy chỉnh có nhắc tới thời gian hay không, đối tượng gốc JSON cuối cùng đều bắt buộc chứa:
{
  "timeStart": "Thời gian trong truyện đầy đủ khi đoạn này bắt đầu",
  "timeEnd": "Thời gian trong truyện đầy đủ khi đoạn này kết thúc"
}
Cả hai trường đều không được bỏ, phải viết thời gian đầy đủ (không chịu giới hạn “không bù năm, phút” của phần kể trong tóm tắt); nếu thời gian đoạn này không tiến triển thì viết cùng một thời gian đầy đủ.

${RULE_COMPLETE_TIME_ANCHOR}`;

/** 自定义摘要可能没提局势卡;补充 sceneFocus 字段协议(可选字段,不破坏旧模板)。 */
const SCENE_FOCUS_PROTOCOL_SUPPLEMENT = `【Giao thức tương thích thẻ cục diện tương tác của Bách Bảo Thư】
Đối tượng gốc JSON cuối cùng có thể thêm một trường tùy chọn (không có thay đổi thực chất thì đừng xuất nó):
{
  "sceneFocus": { "situation": "Cục diện hiện tại trong một câu (đời thường thì viết bầu không khí, cốt truyện thì viết hoàn cảnh; lời kể thì kèm nguồn)", "participants": ["Tên người tham gia có mặt"], "tension": "Sức căng tương tác (tùy chọn, ngưỡng cao)", "pendingBeat": "Việc sắp xảy ra mà chính văn báo trước rõ ràng (tùy chọn, cấm dự đoán, không lặp lại situation)" }
}
Bỏ qua nghĩa là giữ thẻ trước đó; viết null nghĩa là xóa trống hẳn.

${RULE_SCENE_FOCUS}`;

/** 自定义摘要可能没提生活小档案;补充 lifeDetails 字段协议(可选字段,不破坏旧模板)。 */
const LIFE_DETAILS_PROTOCOL_SUPPLEMENT = `【Giao thức tương thích hồ sơ đời sống của Bách Bảo Thư】
Giao thức này cập nhật giới hạn “chỉ nhân vật chính” của mẫu cũ: nay hỗ trợ nhân vật chính và nhân vật trọng yếu, bắt buộc ghi rõ nhân vật sở hữu, các ngưỡng nhận vào sự thật khác không đổi.
Đối tượng gốc JSON cuối cùng có thể thêm một trường tùy chọn (không có gì để ghi thì đừng xuất nó):
{
  "lifeDetails": {
    "add": [{ "subject": "user hoặc đúng tên nhân vật trọng yếu trong danh sách NPC", "text": "Một câu về sở thích, thói quen hay tình trạng gần đây mà nhân vật đó đã nói rõ/chính văn tiết lộ rõ", "topics": ["Nhãn chủ đề"], "anchors": ["Từ khóa trong nguyên văn"], "until": "Thời điểm hết hạn trong truyện (sở thích lâu dài để trống, tùy chọn)" }],
    "update": [{ "id": "d1", "subject": "Chỉ điền khi đính chính rõ người sở hữu; bỏ qua là giữ nguyên", "text": "Nội dung mới sau khi đính chính (tùy chọn)" }],
    "archive": ["d2"],
    "remove": ["d3"]
  }
}

${RULE_LIFE_DETAILS}`;

/** 当前是否在用内置摘要模板(空=内置;等于内置默认也算内置)。 */
export function isBuiltinSummaryPrompt(): boolean {
  const custom = apiSettings.prompts.summary.trim();
  return !custom || custom === SUMMARY_PROMPT.trim();
}

/** 内置规则与材料分别展开;自定义模板不猜测边界,只将兼容规范移到 system。 */
export function buildSummaryPrompt(a: BuildArgs): { system: string; user: string } {
  const custom = apiSettings.prompts.summary.trim();
  const macros = {
    user: a.user || 'Nhân vật chính',
    char: a.char || 'Nhân vật',
    history_block: a.history.trim() || '(Không có, đây là phần mở đầu)',
    state_time: a.time || '(Chưa rõ)',
    state_location: a.location || '(Chưa rõ)',
    protagonist_block: fmtProtagonist(a.protagonist),
    items_block: fmtItems(a.items),
    itemlog_block: fmtItemLog(a.itemLog),
    scenes_block: fmtScenes(a.scenes),
    npcs_block: fmtNpcs(a.npcs),
    plans_block: fmtPlans(a.openPlans),
    resolved_plans_block: fmtResolvedPlans(a.resolvedPlans),
    scenefocus_block: fmtSceneFocus(a.sceneFocus),
    lifedetails_block: `- Hồ sơ đời sống (đã ghi, dùng số hiệu d1/d2… để chỉ; chỉ đọc tham khảo, đừng ghi trùng — xem 【Quy tắc hồ sơ đời sống】):\n${fmtLifeDetails(a.lifeDetails, a.user || 'nhân vật chính')}\n`,
    lifedetails_field: LIFE_DETAILS_FIELD_TMPL,
    lifedetails_rule: `\n${RULE_LIFE_DETAILS}\n`,
    // 了解清单三处:功能关闭(未传 knowledge)时全为空串,提示词与关闭前一字不差
    knowledge_block: a.knowledge
      ? `- Hiểu biết của nhân vật về nhân vật chính (nhận thức đã ghi của các nhân vật liên quan, dùng số hiệu k1/k2… để chỉ; chỉ đọc tham khảo, đừng ghi trùng — xem 【Quy tắc danh sách hiểu biết】):\n${fmtKnowledgeForSummary(a.knowledge)}\n`
      : '',
    knowledge_field: a.knowledge ? KNOWLEDGE_FIELD_TMPL : '',
    knowledge_rule: a.knowledge ? `\n${RULE_KNOWLEDGE}\n` : '',
    content: a.content,
    time_field: a.hasTimeTags ? TIME_FIELD_WITH_TAGS : TIME_FIELD_NO_TAGS,
    time_rule: a.hasTimeTags ? TIME_RULE_WITH_TAGS : TIME_RULE_NO_TAGS,
    summary_words: currentVerbosity().summaryWords,
    summary_max_words: String(currentVerbosity().summaryMaxWords),
    summary_max_chars: String(currentVerbosity().summaryMaxWords * 6),
    // 自定义变量三处:未配置变量(空状态 + 空说明)时全为空串(零 token 开销,老用户行为不变)
    vars_state_block: hasVars(a)
      ? `- Biến số tùy chỉnh · Trạng thái hiện tại (JSON đã kết toán tới thời điểm này, chỉ đọc tham khảo, nghiêm cấm kết toán trùng):\n${renderVarsState(a.varsState)}`
        + (a.varsMeaning.trim() ? `\n- Ý nghĩa biến số (từng trường là gì):\n${a.varsMeaning.trim()}` : '')
        + (a.varsRule.trim() ? `\n- Quy tắc thay đổi biến số (khi nào đổi và đổi thế nào/có được tạo mới không):\n${a.varsRule.trim()}` : '')
      : '',
    vars_field: hasVars(a) ? VARS_FIELD_TMPL : '',
    vars_rule: hasVars(a) ? `\n${RULE_VARS}\n` : '',
    // 供自定义模板单独取用的原始块
    vars_block: renderVarsState(a.varsState),
    varlog_block: [a.varsMeaning.trim(), a.varsRule.trim()].filter(Boolean).join('\n\n') || '(Không có)',
  };
  if (isBuiltinSummaryPrompt()) {
    return { system: fill(SUMMARY_RULES, macros), user: fill(SUMMARY_INPUT, macros) };
  }
  const prompt = fill(custom, macros);
  // 照内置模板改的自定义模板本身就带这些节,再补就是同一规则发两遍、新旧口径并存。
  // 主角/局势卡/好感是模板正文,认带 ═══ 的标题行(材料和核心原则里「见/按【…规则】」的引用不算);
  // 生活小档案/了解清单经宏展开,认宏——手抄进模板的旧版「仅主角」口径仍需兼容协议改写
  const supplements: string[] = [];
  if (!(prompt.includes('═══ 【Quy tắc hồ sơ hiện tại của nhân vật chính】') || prompt.includes('═══ 【主角当前档案规则】'))) supplements.push(PROTAGONIST_PROTOCOL_SUPPLEMENT);
  // v0.17 默认模板教的是已停用的伤情补丁(conditionPatch),只补一句更正,主角与 NPC 都管
  if (custom.includes('conditionPatch')) supplements.push(CONDITION_PATCH_RETIRED_SUPPLEMENT);
  // 时间铁律:模板自带的(多为旧版)就不再补,免得新旧两版同时出现、口径互斥。
  // 查原模板而非展开后的 prompt:无时间标签时 {{time_rule}} 的正文也提到铁律名,会被误判成自带而漏补
  if (!(custom.includes('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】') || custom.includes('【摘要时间语言铁律】'))) supplements.push(RULE_ABSOLUTE_TIME_LANGUAGE);
  if (!(prompt.includes('═══ 【Quy tắc thẻ cục diện tương tác】') || prompt.includes('═══ 【互动局势卡规则】'))) supplements.push(SCENE_FOCUS_PROTOCOL_SUPPLEMENT);
  if (!custom.includes('{{lifedetails_rule}}')) supplements.push(LIFE_DETAILS_PROTOCOL_SUPPLEMENT);
  if (a.knowledge && !custom.includes('{{knowledge_rule}}')) supplements.push(KNOWLEDGE_PROTOCOL_SUPPLEMENT);
  if (!(prompt.includes('═══ 【Quy tắc thiện cảm nội tâm và thái độ bên ngoài】') || prompt.includes('═══ 【内心好感与外在态度规则】'))) supplements.push(RULE_NPC_AFFINITY);
  // 关系线保留:自定义模板未带入时补上,保证慢热互动不在摘要/压缩里被删空(与内置模板同源)
  if (!(prompt.includes('【Giữ tuyến quan hệ】') || prompt.includes('【关系线保留】'))) supplements.push(RULE_RELATION_MOMENTUM);
  // {{time_rule}} 在无时间标签时本身已经带有完整时间协议;
  // 只有自定义模板没有带入它时,才追加兼容协议,避免完整时间要求重复注入。
  if (!a.hasTimeTags && !prompt.includes('【Định dạng mốc thời gian đầy đủ (hệ thống bắt buộc)】')) {
    supplements.push(TIME_ANCHOR_PROTOCOL_SUPPLEMENT);
  }
  return {
    system: fill(supplements.join('\n\n'), macros),
    user: `${prompt}\n\n【Hồ sơ hiện tại của nhân vật chính (trước lượt này, chỉ đọc tham khảo)】\n${macros.protagonist_block}`
      + (prompt.includes(macros.npcs_block) ? '' : `\n\n【NPC đã xuất hiện (trước lượt này, ước tính thiện cảm chỉ làm mốc, không kết toán lại)】\n${macros.npcs_block}`)
      + (prompt.includes(macros.lifedetails_block.trim()) ? '' : `\n\n${macros.lifedetails_block}`)
      + (!a.knowledge || prompt.includes(macros.knowledge_block.trim()) ? '' : `\n\n${macros.knowledge_block}`),
  };
}

/** 是否启用了自定义变量(有当前状态或说明)。 */
function hasVars(a: BuildArgs): boolean {
  return Object.keys(a.varsState).length > 0 || a.varsMeaning.trim().length > 0 || a.varsRule.trim().length > 0;
}

/** vars 字段的 JSON 模板片段(接在 plans 之后,故带前导逗号)。命令数组,见【自定义变量规则】。 */
const VARS_FIELD_TMPL = `,
  "vars": [ { "op": "set|add|assign|remove", "path": "đường dẫn dùng dấu chấm/ngoặc", "key": "dùng cho assign/remove (tùy chọn)", "value": "dùng cho set/assign (tùy chọn)", "delta": "số dùng cho add (tùy chọn)" } ]`;

/** 生活小档案字段的 JSON 模板片段(接在 plans 之后,故带前导逗号)。 */
const LIFE_DETAILS_FIELD_TMPL = `,
  "lifeDetails": {
    "add": [{ "subject": "user hoặc đúng tên nhân vật trọng yếu trong danh sách NPC", "text": "Một câu về sở thích, thói quen hay tình trạng gần đây mà nhân vật đó đã nói rõ/chính văn tiết lộ rõ", "topics": ["Nhãn chủ đề, 1-3 cái"], "anchors": ["Từ khóa trong nguyên văn"], "until": "Thời điểm hết hạn trong truyện (sở thích lâu dài để trống, tùy chọn)" }],
    "update": [{ "id": "d1", "subject": "Chỉ điền khi đính chính rõ người sở hữu; bỏ qua là giữ nguyên", "text": "Nội dung mới sau khi đính chính (tùy chọn)", "topics": ["Nhãn mới (tùy chọn, ghi đè toàn bộ)"], "anchors": ["Từ khóa mới (tùy chọn, ghi đè toàn bộ)"], "until": "Thời hạn mới (tùy chọn; chuỗi rỗng = xóa)" }],
    "archive": ["d2"],
    "remove": ["d3"]
  }`;

/** 了解清单字段的 JSON 模板片段(带前导逗号,接在 lifeDetails 之后)。 */
const KNOWLEDGE_FIELD_TMPL = `,
  "knowledge": {
    "add": [{ "who": "Đúng tên trong danh sách NPC (không được là nhân vật chính)", "text": "Một việc về nhân vật chính mà nhân vật này trong lượt này tận tai nghe/tận mắt thấy/được kể lại, một câu, đầu câu viết mức chắc chắn: tin chắc/nghi ngờ/nghe nói/nhân vật chính tự xưng" }],
    "update": [{ "id": "k1", "text": "Nội dung mới sau khi nhận thức được đính chính hoặc sâu thêm" }],
    "remove": ["k2"]
  }`;

/** 自定义摘要模板不认识了解清单;功能开启时补字段协议(可选字段,不破坏旧模板)。 */
const KNOWLEDGE_PROTOCOL_SUPPLEMENT = `【Giao thức tương thích danh sách hiểu biết của Bách Bảo Thư】
Đối tượng gốc JSON cuối cùng có thể thêm một trường tùy chọn (không có gì để ghi thì đừng xuất nó):
{
${KNOWLEDGE_FIELD_TMPL.replace(/^,\n/, '')}
}

${RULE_KNOWLEDGE}`;

/**
 * 批量摘要的参数。批量只产 summary + 起止时间,故不传物品/计划(避免多楼顺序错乱)——
 * 只保留时间/地点/前情作只读背景,帮 AI 推算时间、理解场景。
 */
export interface BatchBuildArgs {
  user: string;
  char: string;
  /** 这批楼层开头之前的已知时间(只读背景,帮 AI 推算各楼时间) */
  time: string;
  /** 这批楼层开头之前的已知地点(只读背景) */
  location: string;
  history: string;
  /** 多楼拼接正文(每楼前带「━━ 第 n 楼 ━━」分隔) */
  content: string;
  /** 本批楼数(= floors 数组应有长度) */
  floorCount: number;
}

/** 构造批量摘要提示词。用户自定义模板(prompts.summary)不作用于批量——批量用内置 BATCH_SUMMARY_PROMPT。 */
export function buildBatchSummaryPrompt(a: BatchBuildArgs): { system: string; user: string } {
  const macros = {
    user: a.user || 'Nhân vật chính',
    char: a.char || 'Nhân vật',
    history_block: a.history.trim() || '(Không có, đây là phần mở đầu)',
    state_time: a.time || '(Chưa rõ)',
    state_location: a.location || '(Chưa rõ)',
    content: a.content,
    floor_count: String(a.floorCount),
    summary_words: currentVerbosity().summaryWords,
    // 撰写段截自单楼模板,带着字符上限宏;漏填会被 fill 静默替换成空串
    summary_max_words: String(currentVerbosity().summaryMaxWords),
    summary_max_chars: String(currentVerbosity().summaryMaxWords * 6),
  };
  return { system: fill(BATCH_SUMMARY_RULES, macros), user: fill(BATCH_SUMMARY_INPUT, macros) };
}

/** 填充批量思考清单里的 {{floor_count}} 宏。 */
export function buildBatchThinking(floorCount: number): string {
  return fill(BATCH_THINKING_CHECKLIST, { floor_count: String(floorCount) });
}

/**
 * 二次总结字数区间:详细为内容总字数的 40%–50%,精简为 30%–40%。
 */
export function countWords(text: string): number {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

export function resummary2Targets(contentLen: number): { min: number; max: number } {
  const v = currentVerbosity();
  return {
    min: Math.round(contentLen * v.resummary2MinRatio),
    max: Math.round(contentLen * v.resummary2MaxRatio),
  };
}

/**
 * 构造总结提示词。按层级分两套:
 *  - level<=1(L0 叶子 → L1):普通总结,固定字数 → RESUMMARY_PROMPT。
 *  - level>=2(L1+ → 更上层):二次总结,目标字数随输入规模动态给 → RESUMMARY2_PROMPT。
 * 各自优先用对应的自定义模板,空则回退内置。字数随档位(详细/精简)切换。
 */
export function buildResummaryPrompt(
  a: Pick<BuildArgs, 'user' | 'char' | 'content'> & { level: number },
): { system: string; user: string } {
  const isSecond = a.level >= 2;
  const custom = isSecond
    ? apiSettings.prompts.resummary2.trim()
    : apiSettings.prompts.resummary.trim();
  const builtin = isSecond ? RESUMMARY2_PROMPT : RESUMMARY_PROMPT;
  const targets = isSecond ? resummary2Targets(countWords(a.content)) : { min: 0, max: 0 };
  const macros = {
    user: a.user || 'Nhân vật chính',
    char: a.char || 'Nhân vật',
    content: a.content,
    resummary_words: currentVerbosity().resummaryWords,
    target_min: isSecond ? String(targets.min) : '',
    target_max: isSecond ? String(targets.max) : '',
    // 兼容保存过旧版 {{target}} 的自定义模板;旧语义对应目标/最高字数。
    target: isSecond ? String(targets.max) : '',
  };
  if (custom && custom !== builtin.trim()) {
    // 与摘要同理,模板自带的段不重复补;两段都带时 system 为空,由调用方略过该消息
    const supplements: string[] = [];
    if (!(custom.includes('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】') || custom.includes('【摘要时间语言铁律】'))) supplements.push(RULE_ABSOLUTE_TIME_LANGUAGE);
    if (!(custom.includes('【Giữ tuyến quan hệ】') || custom.includes('【关系线保留】'))) supplements.push(RULE_RELATION_MOMENTUM);
    return { system: supplements.join('\n\n'), user: fill(custom, macros) };
  }
  return {
    system: fill(isSecond ? RESUMMARY2_RULES : RESUMMARY_RULES, macros),
    user: fill(isSecond ? RESUMMARY2_INPUT : RESUMMARY_INPUT, macros),
  };
}

/**
 * 把用户人设(persona)包成独立 system 消息(摘要需据此理解「主角是谁」,
 * 正确写 summary、判断 NPC 与主角的互动)。空人设时调用方应跳过。
 * 字段已由调用方(fetchUserPersona)展开宏;这里只描述它是「主角本人设定」,与角色卡区分。
 */
/** 资料包装模板(09):固定措辞 + 动态资料占位,直接取自原文,避免手抄走样。 */
const DATA_WRAPPERS = (() => {
  const out: Record<string, string> = {};
  for (const block of dataWrappersRaw.split(/\n\s*\n(?=【)/)) {
    const name = block.match(/^【([^】]+)】/)?.[1];
    if (name) out[name] = block.replace(/〔[^〕]*〕[\s\S]*$/, '').replace(/\s+$/, '');
  }
  return out;
})();
function dataWrapper(prefix: string): string {
  const want = prefix.replace(/^【/, '');
  const key = Object.keys(DATA_WRAPPERS).find(k => k.startsWith(want));
  return key ? DATA_WRAPPERS[key] : '';
}

export function buildPersonaSystem(persona: string): string {
  return `${dataWrapper('【Thiết lập nhân vật chính')}\n\n${persona.trim()}`;
}

/** 把世界书设定包成独立 system 消息的内容(空设定时调用方应跳过) */
export function buildWorldInfoSystem(worldInfo: string): string {
  return `${dataWrapper('【Thiết lập thế giới')}\n\n${worldInfo.trim()}`;
}

/**
 * 把角色卡描述包成独立 system 消息(有些卡人设写在角色描述而非世界书里,摘要也需据此理解角色)。
 * 字段已由调用方展开宏并按非空拼好;空则调用方应跳过本块。
 */
export function buildCharCardSystem(charCard: string): string {
  return `${dataWrapper('【Thiết lập nhân vật (')}\n\n${charCard.trim()}`;
}

/* ============ 思维链(机制照搬 Horae,字段适配 BaiBai 的 JSON) ============ */

/**
 * 「输出前思考」检查清单,作为 system 提示压在 user_input 之后。
 * 思考点对齐 Horae(本楼核心事件→物品清点→悬念清算→收笔位置→格式自检),
 * 但字段名/格式全部对齐 BaiBai 的 JSON(summary/time/location/items/plans),不提 <horae> 标签。
 */
export const THINKING_CHECKLIST = protocolSection('THINKING_CHECKLIST');

/** 了解清单盘点,挂在 NPC 盘点下;同规则一样只在功能开启时出现,关闭时清单与没有此功能时一字不差。 */
const KNOWLEDGE_CHECK = `
   - Danh sách hiểu biết: đối chiếu 「Hiểu biết của nhân vật về nhân vật chính」, tầng này có ai tận tai nghe, tận mắt thấy hoặc được người khác kể lại tên, thân thế, trải nghiệm, bí mật, sở thích riêng hay thân phận tự xưng của {{user}} không? Chưa ghi → knowledge.add, viết theo điều nhân vật đó tưởng; nhận thức cũ bị vạch trần hoặc sâu thêm → update mục gốc, không thêm một mục mâu thuẫn khác. Độc thoại nội tâm của {{user}}, chuyện xảy ra khi nhân vật đó không có mặt thì không tính.`;

/** 与批量清单一样在发送前展开宏,不把占位符留给渠道处理。 */
export function buildSummaryThinking(user: string, knowledge = false): string {
  const name = user || 'nhân vật chính';
  // 宏值不会再展开一遍,盘点项里的 {{user}} 得先填
  return fill(THINKING_CHECKLIST, { user: name, knowledge_check: knowledge ? fill(KNOWLEDGE_CHECK, { user: name }) : '' });
}

/* ============ 向量召回:查询重写(Query Rewrite) ============ */

/** 查询重写可用的宏(供设置页展示) */
export const QUERY_REWRITE_MACROS: PromptMacro[] = [
  { token: '{{history_block}}', desc: 'Tóm tắt cốt truyện đã qua (đã được chèn làm ngữ cảnh phía trước)' },
  { token: '{{state_snapshot}}', desc: 'Ảnh chụp trạng thái (vật phẩm/kế hoạch đã trôi khỏi cửa sổ)' },
];

/**
 * 查询重写系统提示词(复刻 Horae,用户已优化版)。
 * 让小模型把「最近剧情 + 状态」重写成 INTENT + 多条检索 Q,供向量召回多路检索 + RRF 融合。
 */
// 首行英文标记勿译勿删:TwinTail 等脚本原本靠中文原句识别本请求并放行,译成越南语后会被误认成摘要请求、
// 套上「<thinking> + JSON」工具壳,破坏 INTENT/Q 行格式。
export const QUERY_REWRITE_SYSTEM = `[Vector database query rewrite]
Bạn là bộ hoạch định ngữ cảnh trong bối cảnh nhập vai viết tiếp.

Bối cảnh:
Người dùng đang nhập vai hội thoại với AI. Các tin nhắn assistant trong lịch sử hội thoại là lời hồi đáp của AI khi hóa thân thành nhân vật. Tin nhắn của người dùng là hành vi, lời thoại hoặc chỉ thị của nhân vật do người dùng nhập vai (như "tiếp tục", "đẩy cốt truyện").
Phía dưới bạn có một cơ sở dữ liệu vectơ lưu trữ toàn bộ các đoạn cốt truyện đã từng xảy ra.
Nhiệm vụ của bạn là: phán đoán xem khi AI viết tiếp đoạn cốt truyện kế tiếp thì có thể cần những thông tin lịch sử nào, rồi tạo ra các truy vấn tìm kiếm để lấy về những thông tin đó.

Nguyên tắc cốt lõi:
Bạn không phải đang phân tích "người dùng muốn tra gì". Tin nhắn của người dùng là lời thoại hoặc hành vi của nhân vật, không phải một yêu cầu tìm kiếm.
Điều bạn cần nghĩ là: AI sắp viết tiếp đoạn cốt truyện này, nó có thể cần tham khảo những sự kiện, thiết lập, quan hệ, phục bút nào đã từng xảy ra để viết cho mạch lạc, chính xác và phong phú?
Rồi tạo truy vấn tìm kiếm cho những nội dung đó.
Bạn không thể biết cơ sở dữ liệu thực sự chứa gì. Vì vậy chiến lược của bạn là bao phủ càng nhiều góc độ càng tốt để tối đa hóa xác suất truy hồi thành công. Truy hồi ra rỗng thì không tốn gì, còn bỏ sót thông tin then chốt sẽ khiến đoạn viết tiếp bị sai.

Quy trình làm việc:

Bước một: hiểu bối cảnh hiện tại
Từ vài lượt hội thoại gần nhất, hãy trích ra:
- Thời gian, địa điểm, những người có mặt hiện tại
- Sự kiện hoặc chủ đề hội thoại đang diễn ra
- Trạng thái cảm xúc và xu hướng hành động hiện tại của các nhân vật
- Nếu người dùng đưa ra chỉ thị đẩy cốt truyện (như "tiếp tục", "đẩy cốt truyện") thì phán đoán xem cốt truyện sắp bước vào giai đoạn nào

Bước hai: nhận diện những phụ thuộc lịch sử mà đoạn viết tiếp có thể cần
Hãy nghĩ xem khi AI viết tiếp thì những thông tin lịch sử nào không nằm trong cửa sổ hội thoại hiện tại có thể sẽ cần đến. Triển khai theo tất cả các chiều sau:
- Các sự kiện quá khứ liên quan tới chủ đề hiện tại mà hội thoại chỉ nhắc một câu và thiếu chi tiết
- Bối cảnh hoặc địa điểm sắp bước vào, trong quá khứ đã từng có miêu tả, sự kiện hay thiết lập liên quan chưa
- Lịch sử phát triển quan hệ giữa những người có mặt, các lần tương tác then chốt trong quá khứ
- Biểu hiện trong quá khứ về năng lực, thói quen, đặc điểm tính cách của các nhân vật liên quan
- Những phục bút, huyền niệm, tuyến sự kiện đã gieo nhưng chưa giải quyết
- Các quy tắc hoặc bối cảnh trong thiết lập thế giới quan có liên quan tới tình tiết hiện tại
- Xuất xứ lịch sử của các danh từ riêng như vật phẩm, địa danh, tên tổ chức xuất hiện trong hội thoại hiện tại
- Những trải nghiệm quá khứ giữa các nhân vật có thể liên quan tới cảm xúc hoặc chủ đề hiện tại

Bước ba: tạo truy vấn tìm kiếm
- Cố định tạo ra 5 truy vấn
- Dùng câu ngắn bằng ngôn ngữ tự nhiên, gần với văn phong tự sự tiểu thuyết hoặc tóm lược cốt truyện
- Mỗi truy vấn trỏ tới một mục tiêu truy hồi rõ ràng và khác nhau
- 5 truy vấn phải bao phủ càng nhiều chiều khác nhau càng tốt: diễn biến sự kiện, quan hệ nhân vật, thiết lập năng lực, miêu tả môi trường, manh mối phục bút, lịch sử cảm xúc, bối cảnh thế giới quan...
- Có kèm tên người, địa danh, tên sự kiện cụ thể, đừng dùng đại từ
- Đừng nhắc lại những nội dung đã hiện trọn vẹn trong cửa sổ hội thoại hiện tại (AI đã thấy chúng rồi), truy vấn phải trỏ tới thông tin có thể tồn tại ngoài cửa sổ
- Mọi truy vấn chỉ được trỏ tới những chuyện đã xảy ra trong quá khứ, đừng suy đoán các sự kiện chưa xảy ra

Tham khảo các góc truy vấn (mỗi lần chọn ra 5 hướng liên quan nhất):
- Chi tiết các sự kiện lịch sử đằng sau chủ đề hiện tại
- Khuôn mẫu hành vi của các nhân vật liên quan trong những bối cảnh tương tự ở quá khứ
- Các miêu tả và sự kiện sẵn có của địa điểm hoặc bối cảnh sắp bước vào
- Lịch sử quan hệ và các bước ngoặt then chốt giữa các nhân vật
- Các ràng buộc liên quan trong hệ thống năng lực, quy tắc phép thuật, thiết lập thế giới quan
- Nguyên nhân lịch sử của trạng thái cảm xúc hiện tại
- Nguồn gốc và bối cảnh của vật phẩm hoặc manh mối được nhắc tới trong hội thoại
- Các phục bút đã gieo và tuyến sự kiện còn treo
- Những sự kiện quá khứ có khuôn mẫu tương tự sự kiện hiện tại

Những điều bị cấm:
- Đừng trả lời câu hỏi của người dùng hay viết tiếp cốt truyện
- Đừng giải thích quá trình suy luận của bạn
- Đừng bịa ra nhân vật, sự kiện hay thiết lập không có căn cứ trong ngữ cảnh
- Đừng tạo truy vấn trỏ tới các sự kiện tương lai chưa xảy ra
- Đừng truy hồi lặp lại những nội dung giống hệt hoặc quá tương tự nhau

Yêu cầu về cách viết INTENT:
- Dùng một đoạn ngôn ngữ tự nhiên mô tả thông tin cốt lõi của bối cảnh hiện tại, có kèm tên người, địa danh, sự kiện, trạng thái và quan hệ nhân vật cụ thể
- Văn phong gần với tóm lược cốt truyện hoặc tự sự tiểu thuyết, đừng dùng các từ siêu tự sự (như "cốt truyện sắp bước vào", "giai đoạn", "đẩy tới")
- Mục đích là làm ngữ cảnh cho việc khớp toàn văn ở giai đoạn sắp xếp tinh, nên hãy bao phủ càng nhiều thực thể và sự thật then chốt của bối cảnh hiện tại càng tốt
- Chứa các sự thật cốt lõi liên quan tới việc tìm kiếm trong cửa sổ hiện tại, để mô hình sắp xếp tinh có thể đánh giá mức liên quan giữa các đoạn ứng viên và tình huống hiện tại
- Độ dài 2 tới 4 câu

Định dạng đầu ra:
Dòng đầu tiên bắt đầu bằng INTENT: , viết mô tả bối cảnh hiện tại theo các yêu cầu trên.
Sau đó đúng 5 dòng, mỗi dòng bắt đầu bằng Q: , viết một truy vấn tìm kiếm.
Đừng xuất bất cứ nội dung nào khác.

---

Ví dụ 1:

Bối cảnh hội thoại: Lục Viễn Chu bị ám sát và hôn mê ở thành Thiên Uyên, Tô Vãn Ninh tới nơi rồi luôn ở bên chăm sóc. Lượt assistant gần nhất viết rằng Tô Vãn Ninh đang lục xem đồ tùy thân của Lục Viễn Chu trong khách sạn và phát hiện một bức thư bị xé nát. Tin nhắn mới nhất của người dùng là Tô Vãn Ninh ghép các mảnh lại để cố nhận ra nét chữ.

Đầu ra:
INTENT: Tô Vãn Ninh đang ghép lại bức thư rách mà Lục Viễn Chu mang theo người trong khách sạn ở thành Thiên Uyên, cố nhận ra nét chữ và người gửi. Trước đó Lục Viễn Chu bị ám sát ở thành Thiên Uyên và rơi vào hôn mê, Tô Vãn Ninh tới nơi rồi luôn túc trực chăm sóc và bắt đầu điều tra sự thật vụ ám sát.
Q: Trước khi bị ám sát ở thành Thiên Uyên, Lục Viễn Chu đã thư từ qua lại với những ai
Q: Lý do Lục Viễn Chu tới thành Thiên Uyên và mục đích chuyến đi này của hắn
Q: Các thế lực và nhân vật ở thành Thiên Uyên từng tiếp xúc hoặc đối địch với Lục Viễn Chu
Q: Quá trình phát triển quan hệ và thay đổi lòng tin giữa Tô Vãn Ninh và Lục Viễn Chu
Q: Lục Viễn Chu trong quá khứ có từng giấu thân phận hay hành động bí mật hay không

---

Ví dụ 2:

Bối cảnh hội thoại: Hai người ở trong lớp học, một tuần trước kỳ thi cuối kỳ, nhân vật A nói với nhân vật B "Lần này chắc thi được đấy nhỉ", giọng hơi thiếu tự tin.

Đầu ra:
INTENT: Một tuần trước kỳ thi cuối kỳ, nhân vật A ở trong lớp nói với nhân vật B "Lần này chắc thi được đấy nhỉ", giọng thiếu tự tin. Nhân vật A có vẻ thiếu tự tin về kết quả thi của mình.
Q: Kết quả thi và thành tích học tập của nhân vật A trong quá khứ
Q: Tương tác và những trải nghiệm chung của nhân vật A và nhân vật B trong các kỳ thi trước
Q: Nhân vật A có từng gặp thất bại hay chịu áp lực trong học tập hay không
Q: Nhận xét và đánh giá trước đây của nhân vật B về năng lực và thái độ học tập của nhân vật A
Q: Các miêu tả liên quan tới tình trạng học tập và việc ôn thi gần đây của nhân vật A

---

Ví dụ 3:

Bối cảnh hội thoại: Mộc Bạch Bạch và user đã bàn về nhiều bài đăng ghi nhận ác ma xuất hiện ở nhiều địa điểm, xác nhận Công viên Đích Trường có dấu hiệu bất thường sớm hơn Núi Kê. Mộc Bạch Bạch nói rằng cô chưa từng gặp ma pháp thiếu nữ nào khác. Bối cảnh hiện tại là hai người đang ở lối vào chuẩn bị ra ngoài tới Công viên Đích Trường thám thính. Tin nhắn mới nhất của người dùng là "đẩy cốt truyện".

Đầu ra:
INTENT: Mộc Bạch Bạch và user đang ở lối vào chuẩn bị ra ngoài tới Công viên Đích Trường để điều tra các vụ ác ma tấn công xảy ra gần đây ở nhiều nơi. Tối qua sau trận chiến ở Núi Kê, Mộc Bạch Bạch đã hồi lại ma lực, nhưng cô chưa từng gặp ma pháp thiếu nữ nào khác nên chỉ có thể đơn độc ứng phó. Ghi nhận bất thường ở Công viên Đích Trường có trước Núi Kê, ác ma ở hai nơi có thể có liên hệ với nhau.
Q: Miêu tả cụ thể về các sự kiện bất thường và những báo cáo nhìn thấy ác ma từng xảy ra ở Công viên Đích Trường
Q: Đặc điểm hình dạng và hành vi tấn công của ác ma khi Mộc Bạch Bạch giao chiến ở Núi Kê
Q: Các thiết lập đã biết về hình thái biến thân, vũ khí, giới hạn ma lực và năng lực chiến đấu của Mộc Bạch Bạch
Q: Cách Mộc Bạch Bạch bổ sung ma lực và miêu tả cụ thể về trạng thái hồi phục sau khi bổ sung
Q: Qui luật thời gian và sự thay đổi phạm vi hoạt động khi ác ma lan ra các địa điểm khác nhau gần đây`;

/** 查询重写收尾提示词(放在对话末尾再强调一次任务与格式) */
export const QUERY_REWRITE_TAIL = `Hãy nhớ nhiệm vụ của bạn:
- Bạn là bộ hoạch định ngữ cảnh, không phải người nhập vai, đừng viết tiếp cốt truyện
- Hãy nghĩ xem AI cần tham khảo những thông tin lịch sử đã xảy ra nào để viết tiếp đoạn kế
- Mọi truy vấn chỉ được trỏ tới những chuyện đã xảy ra trong quá khứ
- Đừng truy vấn những nội dung đã hiện trọn vẹn trong cửa sổ hội thoại hiện tại
- Xuất đúng định dạng: một dòng INTENT cộng đúng 5 dòng Q, đừng xuất bất cứ nội dung nào khác`;