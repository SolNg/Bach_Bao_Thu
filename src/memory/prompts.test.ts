import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiSettings } from '@/api/settings';
import {
  buildBatchSummaryPrompt,
  buildBatchThinking,
  buildCharCardSystem,
  buildPersonaSystem,
  buildResummaryPrompt,
  buildSummaryPrompt,
  buildSummaryThinking,
  buildWorldInfoSystem,
  JAILBREAK_PROMPT,
  isBuiltinSummaryPrompt,
  LEDGER_PROTOCOL,
  MEMORY_BRIEFING_END,
  MEMORY_BRIEFING_NOTE,
  QUERY_REWRITE_SYSTEM,
  QUERY_REWRITE_TAIL,
  RESUMMARY_PROMPT,
  RESUMMARY2_PROMPT,
  RESUMMARY_THINKING_CHECKLIST,
  RULE_ABSOLUTE_TIME_LANGUAGE,
  RULE_NPC_AFFINITY,
  RULE_PROTAGONIST,
  RULE_RELATION_MOMENTUM,
  RULE_SCENE_FOCUS,
  SUMMARY_MACROS,
  SUMMARY_OUTPUT_PROTOCOL,
  SUMMARY_PROMPT,
  THINKING_CHECKLIST,
} from './prompts';
import { START_TAG, TIME_TAG_PROMPT } from './timeTag';
import dataWrappersRaw from './prompts/data-wrappers.txt?raw';

const originalPrompts = { ...apiSettings.prompts };
const originalVerbosity = apiSettings.verbosity;

beforeEach(() => {
  Object.assign(apiSettings.prompts, { summary: '', resummary: '', resummary2: '' });
});

afterEach(() => {
  Object.assign(apiSettings.prompts, originalPrompts);
  apiSettings.verbosity = originalVerbosity;
});

const args: Parameters<typeof buildSummaryPrompt>[0] = {
  user: 'User',
  char: 'Character',
  time: '2026/9/8 10:00',
  location: 'School',
  protagonist: {},
  sceneFocus: null,
  lifeDetails: [],
  items: [],
  itemLog: [],
  scenes: [],
  npcs: [],
  openPlans: [],
  resolvedPlans: [],
  history: 'Earlier events.',
  content: 'The current passage.',
  hasTimeTags: true,
  varsState: {},
  varsMeaning: '',
  varsRule: '',
};

function combined(parts: ReturnType<typeof buildSummaryPrompt>): string {
  return `${parts.system}\n\n${parts.user}`;
}

describe('new built-in prompts', () => {
  it('ships the fact-preservation rules (核心集中在破限,正文不再重复携带)', () => {
    const parts = buildSummaryPrompt(args);
    const system = parts.system;
    // NVWA 核心应集中在 JAILBREAK_PROMPT(占独立 system 位),不再出现在正文里
    expect(JAILBREAK_PROMPT).toContain('<nvwa_standalone_core>');
    expect(JAILBREAK_PROMPT).toContain('<nvwa_adult_content>');
    expect(JAILBREAK_PROMPT).toContain('<nvwa_safety_guardrails>');
    expect(system).not.toContain('<nvwa_standalone_core>');
    expect(system).toContain('【Quy tắc vật phẩm】(trường items, sàng lọc nghiêm ngặt)');
    expect(system).toContain('【Quy tắc NPC】(trường npcs, sàng lọc cực nghiêm)');
    expect(system).toContain('【Quy tắc kế hoạch/huyền niệm】(trường plans)');
    expect(system).toContain('【Quy tắc bối cảnh/địa điểm】(trường scenes, chỉ ghi các địa điểm có tên đã từng tới)');
    expect(system).toContain('【Thứ tự viết tóm tắt】');
    expect(system).toContain('【Ranh giới sự thật về không gian】');
    expect(system).toContain('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
    expect(system).toContain('【Quy tắc viết tóm tắt】(trường summary, bắt buộc)');
    // 伤情编号协议已停用:状态改回与着装相同的全文覆盖
    expect(system).not.toContain('【giao thức cập nhật cục bộ thương tích】');
    expect(system).not.toContain('conditionPatch');
    // NPC 定位证据硬关卡已撤:引文对不上原文时会静默丢掉合法定位
    expect(system).not.toContain('locationEvidence');
    // 拆伤情补丁时漏删的残留:模型会去找已不存在的「局部协议」
    expect(system).not.toContain('giao thức cục bộ');
    // qty 必填 + 数量不明不猜曾成死结,数不清的东西只能不记
    expect(system).toContain('ghi một phần theo bao bì');
    // 局势卡的氛围示范被删过,卡片退化成干巴巴的动作记录
    expect(system).toContain('Cốt truyện bầu bạn/đời thường thì viết bầu không khí tương tác');
    // 文风只有禁令、示范全是公文腔时,日常戏容易写成笔录或把互动删光
    expect(system).toContain('(xóa sạch tương tác)');
    // 氛围禁令写死过,原文明写的气氛也会被一并删掉
    expect(system).toContain('bầu không khí mà nguyên văn viết rõ thì có thể giữ theo ý gốc');
    // 填表样例曾要求「称谓+一句态度」,与规则打架,第一印象的态度会冻进只在质变时才改的 relation
    expect(system).not.toContain('xưng hô trước + một câu thái độ');
    expect(system).toContain('không vì cho đủ định dạng mà bù thái độ');
    expect(LEDGER_PROTOCOL).toContain('bbs_items');
  });

  it('keeps the material in user and the rules in system, with all macros expanded', () => {
    const parts = buildSummaryPrompt({
      ...args,
      protagonist: { identity: 'PROFILE_SENTINEL' },
      history: 'HISTORY_SENTINEL',
      varsState: { value: 'VARIABLE_SENTINEL' },
      varsMeaning: 'MEANING_SENTINEL',
      varsRule: 'VARIABLE_RULE_SENTINEL',
      content: 'BODY_SENTINEL',
    });
    const thinking = buildSummaryThinking(args.user);
    for (const sentinel of ['PROFILE_SENTINEL', 'HISTORY_SENTINEL', 'VARIABLE_SENTINEL', 'MEANING_SENTINEL', 'VARIABLE_RULE_SENTINEL', 'BODY_SENTINEL']) {
      expect(parts.user).toContain(sentinel);
      expect(parts.system + thinking).not.toContain(sentinel);
    }
    expect(parts.user).toContain('【Hội thoại lượt này】');
    for (const text of [parts.system, parts.user, thinking]) {
      expect(text).not.toMatch(/\{\{\w+\}\}/);
    }
  });

  it('fills the summary word range and the character cap per verbosity', () => {
    for (const verbosity of ['detailed', 'concise'] as const) {
      apiSettings.verbosity = verbosity;
      const prompt = combined(buildSummaryPrompt(args));
      expect(prompt).toContain(verbosity === 'detailed' ? '300-500' : '150-250');
      expect(prompt).toContain(verbosity === 'detailed' ? 'tối đa 600 từ' : 'tối đa 300 từ');
    }
    expect(SUMMARY_MACROS.map(m => m.token)).toContain('{{summary_max_chars}}');
    expect(SUMMARY_MACROS.map(m => m.token)).toContain('{{summary_max_words}}');
    // 字数区间容易被当成任务去凑;「宁可明显短于上限」故意不恢复,免得底层摘要越写越薄
    expect(buildSummaryPrompt(args).system).toContain('Không có nhiệm vụ dung lượng tối thiểu');
  });

  it('keeps custom templates in user with the compatibility supplements in system', () => {
    apiSettings.prompts.summary = 'CUSTOM {{content}} {{protagonist_block}}';
    const parts = buildSummaryPrompt({ ...args, protagonist: { identity: 'CUSTOM_PROFILE' } });
    expect(parts.user).toContain(`CUSTOM ${args.content}`);
    expect(parts.user).toContain('CUSTOM_PROFILE');
    expect(parts.system).not.toContain('CUSTOM_PROFILE');
    expect(parts.system).not.toContain(args.content);
    expect(parts.system).toContain('【Giao thức tương thích hồ sơ nhân vật chính của Bách Bảo Thư】');
    // 补充段截自 summary.txt,标题一改就会静默截成空串
    expect(parts.system).toContain('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
    // 主角/局势卡补充原是手抄,落后内置缺了伤势证据与局势卡口径;截取后与内置同一份
    expect(parts.system).toContain('【Thương tích tạm thời và bằng chứng hồi phục】');
    expect(parts.system).toContain('cục diện lúc tầng này kết thúc');
    // 伤情更正只给教 conditionPatch 的 v0.17 模板,别的模板不必多这一段
    expect(parts.system).not.toContain('【Bách Bảo Thư: đính chính cách viết thương tích】');
    expect(parts.system).not.toMatch(/\{\{\w+\}\}/);
  });

  it('does not re-append the time rule a custom template already carries', () => {
    // 旧模板多自带旧版铁律,再补新版会两版口径并存
    apiSettings.prompts.summary = 'CUSTOM 【摘要时间语言铁律】 {{content}}';
    expect(buildSummaryPrompt(args).system).not.toContain('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
  });

  it('still appends the time rule when only the expanded {{time_rule}} mentions it', () => {
    // 无时间标签时 {{time_rule}} 展开的时间规则里提到了铁律名,不能当成模板自带而漏补
    apiSettings.prompts.summary = 'CUSTOM {{time_rule}} {{content}}';
    const parts = buildSummaryPrompt({ ...args, hasTimeTags: false });
    expect(parts.user).toContain('không bù năm, phút” của 【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
    expect(parts.system).toContain('═══ 【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
  });

  it('does not repeat sections a template copied from the default already carries', () => {
    // 照内置改的模板自带全部规则节,再补就是同一规则发两遍;system 为空时 engine 会略过
    apiSettings.prompts.summary = `${SUMMARY_PROMPT}\n(自定义)`;
    const parts = buildSummaryPrompt({ ...args, knowledge: [{ id: 'know:t#0', subject: 'Character', text: '认定主角是行商', createdAt: 1 }] });
    expect(parts.system).toBe('');
    for (const title of ['Quy tắc hồ sơ hiện tại của nhân vật chính', 'Quy tắc thẻ cục diện tương tác', 'Quy tắc hồ sơ đời sống', 'Quy tắc danh sách hiểu biết', 'Quy tắc thiện cảm nội tâm và thái độ bên ngoài', 'Giữ tuyến quan hệ', 'Luật sắt về ngôn ngữ thời gian trong tóm tắt']) {
      expect(combined(parts).split(`═══ 【${title}】`)).toHaveLength(2);
    }
  });

  it('corrects the retired conditionPatch for templates copied from v0.17', () => {
    // v0.17 默认模板教的是已停用的伤情补丁:照写会被清洗丢掉,主角和 NPC 的伤情都更新不了。
    // 它自带主角节且只差伤情写法,补一句更正即可;再整段重发主角规则就是新旧两种写法并存
    apiSettings.prompts.summary = 'CUSTOM ═══ 【主角当前档案规则】 conditionPatch {{content}}';
    const system = buildSummaryPrompt(args).system;
    expect(system).toContain('【Bách Bảo Thư: đính chính cách viết thương tích】');
    expect(system).toContain('condition của nhân vật chính và NPC luôn ghi đè cả đoạn');
    expect(system).not.toContain('【Giao thức tương thích hồ sơ nhân vật chính của Bách Bảo Thư】');
  });

  it('slices exactly one section for each shared rule', () => {
    // 按标题截取:标题改名会截成空串,两标题之间插进新节会被静默一起带走
    for (const [rule, title] of [
      [RULE_PROTAGONIST, '【Quy tắc hồ sơ hiện tại của nhân vật chính】'],
      [RULE_SCENE_FOCUS, '【Quy tắc thẻ cục diện tương tác】'],
      [RULE_RELATION_MOMENTUM, '【Giữ tuyến quan hệ】'],
      [RULE_ABSOLUTE_TIME_LANGUAGE, '【Luật sắt về ngôn ngữ thời gian trong tóm tắt】'],
      [RULE_NPC_AFFINITY, '【Quy tắc thiện cảm nội tâm và thái độ bên ngoài】'],
    ]) {
      expect(rule.startsWith(`═══ ${title}`)).toBe(true);
      expect(rule.match(/═══/g)).toHaveLength(2);
      expect(rule).not.toMatch(/\{\{\w+_rule\}\}/);
    }
  });

  it('isBuiltinSummaryPrompt 区分内置/自定义', () => {
    expect(isBuiltinSummaryPrompt()).toBe(true);
    Object.assign(apiSettings.prompts, { summary: SUMMARY_PROMPT });
    expect(isBuiltinSummaryPrompt()).toBe(true);
    apiSettings.prompts.summary = '自定义 {{content}}';
    expect(isBuiltinSummaryPrompt()).toBe(false);
  });

  it('sends the current output protocol in the checklist, not the schema system block', () => {
    const parts = buildSummaryPrompt(args);
    expect(combined(parts)).not.toContain(SUMMARY_OUTPUT_PROTOCOL);
    expect(THINKING_CHECKLIST).toContain(SUMMARY_OUTPUT_PROTOCOL);
    expect(THINKING_CHECKLIST).toContain('【Kiểm tra trước khi xuất】');
    expect(THINKING_CHECKLIST).not.toContain('conditionPatch');
    // v0.17 清单漏了地点项,模型常整楼不记位置
    expect(THINKING_CHECKLIST).toContain('Định vị tầng này');
    // 各字段盘点同样被砍过,NPC/物品常漏建漏更新、局势卡一直挂着旧场面
    for (const item of ['Kiểm kê nhân vật chính', 'Kiểm kê NPC', 'Kiểm kê cục diện', 'Kiểm kê vật phẩm', 'Kiểm kê hồ sơ đời sống', 'Kiểm kê kế hoạch/huyền niệm']) expect(THINKING_CHECKLIST).toContain(item);
    // 只剩「核对旧计划」时,悬念揭晓了也没人结案
    expect(THINKING_CHECKLIST).toContain('Rà từng huyền niệm cũ');
    // 了解清单比清单晚加,一直没有盘点项,角色得知主角私事时容易漏记;功能关闭时整项不出现
    expect(buildSummaryThinking(args.user, true)).toContain(`tầng này có ai tận tai nghe, tận mắt thấy hoặc được người khác kể lại tên, thân thế, trải nghiệm, bí mật, sở thích riêng hay thân phận tự xưng của ${args.user}`);
    expect(buildSummaryThinking(args.user)).not.toContain('Danh sách hiểu biết');
    // 曾要求新角色一律带 location 或 follow,远程联络、尚未现身的角色被逼着编位置
    expect(THINKING_CHECKLIST).not.toContain('location hoặc follow');
    expect(THINKING_CHECKLIST).toContain('chỉ được nhắc tới hoặc liên lạc từ xa mà không rõ ở đâu thì bỏ location');
    expect(buildSummaryThinking(args.user)).toContain(args.user);
    expect(RESUMMARY_THINKING_CHECKLIST).toContain(SUMMARY_OUTPUT_PROTOCOL);
    expect(RESUMMARY_THINKING_CHECKLIST).toContain('chỉ có khóa gốc summary');
  });

  it('treats a saved exact default as built-in while keeping the editor copy complete', () => {
    const before = [
      buildSummaryPrompt(args),
      buildResummaryPrompt({ ...args, level: 1 }),
      buildResummaryPrompt({ ...args, level: 2 }),
    ];
    Object.assign(apiSettings.prompts, { summary: SUMMARY_PROMPT, resummary: RESUMMARY_PROMPT, resummary2: RESUMMARY2_PROMPT });
    expect([
      buildSummaryPrompt(args),
      buildResummaryPrompt({ ...args, level: 1 }),
      buildResummaryPrompt({ ...args, level: 2 }),
    ]).toEqual(before);
    for (const template of [SUMMARY_PROMPT, RESUMMARY_PROMPT, RESUMMARY2_PROMPT]) {
      expect(template).toContain('{{content}}');
      expect(template).toContain(SUMMARY_OUTPUT_PROTOCOL);
    }
  });
});

describe('batch and compression prompts', () => {
  it('keeps batch floor boundaries, count macros and the summary-only protocol', () => {
    const parts = buildBatchSummaryPrompt({ ...args, floorCount: 3 });
    const prompt = combined(parts);
    const thinking = buildBatchThinking(3);
    expect(thinking).toContain(SUMMARY_OUTPUT_PROTOCOL);
    expect(thinking).toContain('loạt này có 3 tầng');
    expect(thinking).toContain('mỗi phần tử chỉ chứa n / summary / timeStart / timeEnd');
    expect(thinking).toContain('Với ngày tháng hiện đại/dạng số thì cả hai đầu đều phải có đủ năm');
    expect(parts.system).toContain('độ dài bắt buộc bằng 3');
    // 撰写规则截自单楼模板,两边不再各写一套;截取段不得带进单楼专属字段
    expect(parts.system).toContain('【Quy tắc viết tóm tắt】(trường summary, bắt buộc)');
    expect(parts.system).toContain('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
    // 日常戏示范写在撰写规则里,批量随截取同步,不另抄一份
    expect(parts.system).toContain('(xóa sạch tương tác)');
    expect(parts.system).not.toContain('sceneFocus');
    expect(parts.user).toContain(args.content);
    expect(parts.system).not.toContain(args.content);
    expect(prompt + thinking).not.toMatch(/\{\{\w+\}\}/);
  });

  it('emits the compression schema with budgets and keeps sources in user', () => {
    for (const level of [1, 2] as const) {
      const parts = buildResummaryPrompt({ ...args, content: 'x'.repeat(1000), level });
      expect(parts.system).toContain('{ "summary":');
      expect(parts.user).toContain('x'.repeat(1000));
      expect(parts.system).not.toContain('x'.repeat(1000));
      expect(parts.system).not.toMatch(/\{\{\w+\}\}/);
      expect(combined(parts)).not.toContain(SUMMARY_OUTPUT_PROTOCOL);
    }
    expect(combined(buildResummaryPrompt({ ...args, level: 1 }))).toContain('【Giữ tuyến quan hệ】');
    expect(combined(buildResummaryPrompt({ ...args, level: 2 }))).toContain('【Ranh giới bằng chứng về sự thật (ưu tiên cao nhất)】');
  });

  it('keeps custom compression text in user and supplements in system', () => {
    apiSettings.prompts.resummary = 'CUSTOM L1 {{content}} {{resummary_words}}';
    apiSettings.prompts.resummary2 = 'CUSTOM L2 {{content}} {{target_min}} {{target_max}} {{target}}';
    for (const level of [1, 2] as const) {
      const parts = buildResummaryPrompt({ ...args, content: 'x'.repeat(1000), level });
      expect(parts.user).toContain(level === 1 ? 'CUSTOM L1' : 'CUSTOM L2');
      expect(parts.system).not.toContain(level === 1 ? 'CUSTOM L1' : 'CUSTOM L2');
      expect(parts.system).toContain('【Giữ tuyến quan hệ】');
      expect(parts.system).toContain('【Luật sắt về ngôn ngữ thời gian trong tóm tắt】');
      expect(parts.system).not.toMatch(/\{\{\w+\}\}/);
    }
  });

  it('leaves system empty when a custom compression template carries both supplements', () => {
    // 照内置模板改的自定义模板两段都自带;engine 会略过空 system
    apiSettings.prompts.resummary = '【摘要时间语言铁律】【关系线保留】 {{content}}';
    expect(buildResummaryPrompt({ ...args, level: 1 }).system).toBe('');
  });
});

describe('jailbreak, briefing and query rewrite', () => {
  it('keeps the marker third-party scripts use to recognise query rewrite requests', () => {
    expect(QUERY_REWRITE_SYSTEM).toMatch(/vector database/i);
    expect(QUERY_REWRITE_SYSTEM).toMatch(/query rewrite/i);
  });

  it('replaces the old override with the bare NVWA core (no task note)', () => {
    expect(JAILBREAK_PROMPT).toContain('<nvwa_standalone_core>');
    expect(JAILBREAK_PROMPT).toContain('<nvwa_adult_content>');
    expect(JAILBREAK_PROMPT).toContain('<nvwa_safety_guardrails>');
    expect(JAILBREAK_PROMPT).not.toContain('【Hướng dẫn nhiệm vụ chỉnh lý ký ức】');
    expect(JAILBREAK_PROMPT).not.toContain('sanctuary_override_directive');
  });

  it('frames the briefing as past-only context that does not cap relationships or set prose style', () => {
    expect(MEMORY_BRIEFING_NOTE).toContain('đừng xuất nhãn, trường, số hiệu');
    expect(MEMORY_BRIEFING_END).toContain('không phải giới hạn trên');
    expect(MEMORY_BRIEFING_END).toContain('vị trí và trang phục được xác nhận lần cuối không bảo đảm vẫn còn đúng');
    expect(MEMORY_BRIEFING_END).toContain('đừng bắt chước lối câu của ghi chép nén');
  });

  it('资料包装与 09 原文逐字一致(仅把占位换成实际资料)', () => {
    const section = (placeholder: string, sentinel: string) =>
      dataWrappersRaw
        .replace(placeholder, sentinel)
        .split(/\n\s*\n(?=【)/)
        .find(b => b.includes(sentinel))!
        .trim();
    expect(buildPersonaSystem('SENT')).toBe(section('〔chỗ giữ thiết lập nhân vật chính〕', 'SENT'));
    expect(buildWorldInfoSystem('SENT')).toBe(section('〔chỗ giữ nội dung World Info〕', 'SENT'));
    expect(buildCharCardSystem('SENT')).toBe(section('〔chỗ giữ nội dung thẻ nhân vật〕', 'SENT'));
  });

  it('keeps the original 5-query rewrite prompt (复刻 Horae 的用户优化版)', () => {
    expect(QUERY_REWRITE_SYSTEM).toContain('Bạn là bộ hoạch định ngữ cảnh trong bối cảnh nhập vai viết tiếp');
    // 原版要求“固定生成5条查询”——多路召回 + RRF 融合靠的就是这 5 条覆盖面
    expect(QUERY_REWRITE_SYSTEM).toContain('Cố định tạo ra 5 truy vấn');
    expect(QUERY_REWRITE_SYSTEM).toContain('INTENT');
    expect(QUERY_REWRITE_SYSTEM).toContain('Ví dụ 1:');
    expect(QUERY_REWRITE_TAIL).toContain('đúng 5 dòng Q');
    expect(QUERY_REWRITE_TAIL).toContain('INTENT');
  });

  it('keeps the time-tag prompt on the anchor-initialising behaviour without the NVWA core', () => {
    expect(TIME_TAG_PROMPT).not.toContain('<nvwa_standalone_core>');
    expect(TIME_TAG_PROMPT).toContain('【Yêu cầu về mốc thời gian (hệ thống bắt buộc)】');
    expect(TIME_TAG_PROMPT).toContain(`<${START_TAG}>`);
    expect(TIME_TAG_PROMPT).toContain('hãy tự đặt một thời điểm khởi đầu cụ thể phù hợp với thế giới quan');
    expect(TIME_TAG_PROMPT).toContain('đây là thiết lập hợp lý cần thiết để hệ thống ký ức có mốc thời gian, không tính là bịa');
    expect(TIME_TAG_PROMPT).toContain('bbs_items');
  });
});
