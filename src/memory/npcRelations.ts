import type { MemNpc, NpcAffinity, NpcAffinityLevel, NpcPresence } from './types';

function oneLine(value: string | undefined): string {
  return (value ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

function relationKey(value: string): string {
  return value.toLowerCase().replace(/[；;]/g, ';').replace(/\s+/g, ' ').trim();
}

/**
 * 渲染不受在场分档影响的 NPC 长期关系图。
 *
 * 正常派生状态里 NPC 名字唯一；这里仍按规范化名字聚合，以兼容旧数据或异常导入造成的
 * 重名记录。完全相同的关系只输出一次，不同关系全部保留，避免静默缺漏。
 */
export function fmtNpcTiesContext(npcs: Pick<MemNpc, 'name' | 'ties'>[]): string {
  const grouped = new Map<string, { name: string; ties: string[]; seen: Set<string> }>();
  for (const npc of npcs) {
    const name = oneLine(npc.name);
    const ties = oneLine(npc.ties);
    if (!name || !ties) continue;

    const nameKey = name.toLowerCase();
    let entry = grouped.get(nameKey);
    if (!entry) {
      entry = { name, ties: [], seen: new Set<string>() };
      grouped.set(nameKey, entry);
    }
    // ties 的约定格式是分号并列。逐项合并可处理异常旧数据里同名 NPC 的关系集合有交叠，
    // 既不会整行重复，也不会因为简单“保留第一条”而丢掉后续独有关系。
    for (const tie of ties.split(/[；;]/).map(one => one.trim()).filter(Boolean)) {
      const tieKey = relationKey(tie);
      if (entry.seen.has(tieKey)) continue;
      entry.seen.add(tieKey);
      entry.ties.push(tie);
    }
  }

  const rows = [...grouped.values()].map(entry => `  - ${entry.name}:${entry.ties.join(';')}`);
  return rows.length ? `Quan hệ dài hạn giữa các nhân vật (huyết thống/hôn nhân/chủ tớ/tử thù..., không mất hiệu lực dù có mặt hay không):\n${rows.join('\n')}` : '';
}

export interface NpcSummaryView extends NpcAffinity {
  name: string;
  gender?: string;
  age?: string;
  ageTime?: string;
  relation?: string;
  ties?: string;
  title?: string;
  personality?: string;
  important?: boolean;
  outfit?: string;
  condition?: string;
  follow?: boolean;
  location?: string;
  /** 摘要名册在场标记:由 engine 用 classifyNpcPresence 按「本楼之前」的状态算好;缺省不显示标记 */
  presence?: NpcPresence;
}

/** 给摘要模型的已登场 NPC 名册。长期关系必须随既有状态一起给模型，才能做整体覆盖更新。 */
export function fmtNpcSummaryList(npcs: NpcSummaryView[]): string {
  if (!npcs.length) return '  (Không có)';
  return npcs
    .map(n => {
      const star = n.important ? '★ ' : '';
      const inBracket: string[] = [];
      if (oneLine(n.gender)) inBracket.push(oneLine(n.gender));
      if (oneLine(n.age)) inBracket.push(`${oneLine(n.age)}${n.ageTime ? `·ghi lúc ${oneLine(n.ageTime)}` : ''}`);
      const bracket = inBracket.length ? `(${inBracket.join('·')})` : '';
      // 在场标记:只给摘要名册用(presence 由 engine 计算),要 AI 拿它做离场/归场对账而非自行推理。
      const mark = n.presence === 'present' ? '〔Có mặt〕'
        : n.presence === 'nearby' ? '〔Cùng khu vực〕'
          : n.presence === 'absent' ? '〔Không có mặt〕' : '';
      const place = n.follow ? ' [Đồng hành]'
        : oneLine(n.location) ? ` [Ở: ${oneLine(n.location)}]`
          : n.presence ? ' [Không rõ ở đâu]' : '';
      const tail: string[] = [];
      if (oneLine(n.title)) tail.push(oneLine(n.title));
      if (oneLine(n.relation)) tail.push(`Với nhân vật chính: ${oneLine(n.relation)}`);
      if (oneLine(n.ties)) tail.push(`Quan hệ với người khác: ${oneLine(n.ties)}`);
      if (oneLine(n.personality)) tail.push(`Tính cách: ${oneLine(n.personality)}`);
      const affinity = fmtNpcAffinity(n);
      if (affinity) tail.push(`Ước tính thiện cảm và thái độ với nhân vật chính [${affinity}]`);
      const title = tail.length ? ` —— ${tail.join(';')}` : '';
      const state: string[] = [];
      if (oneLine(n.outfit)) state.push(`Trang phục: ${oneLine(n.outfit)}`);
      if (oneLine(n.condition)) state.push(`Trạng thái: ${oneLine(n.condition)}`);
      const stateStr = state.length ? ` 〔${state.join(';')}〕` : '';
      return `  - ${star}${oneLine(n.name)}${bracket}${mark}${place}${title}${stateStr}`;
    })
    .join('\n');
}

export const NPC_AFFINITY_LABELS = {
  affinityInner: ['Cực kỳ ác cảm', 'Không thích', 'Không rõ yêu ghét', 'Có thiện cảm', 'Tình cảm sâu đậm'],
  affinityOuter: ['Thù địch rõ rệt', 'Lạnh nhạt xa cách', 'Không rõ thân hay bài xích', 'Thân thiện gần gũi', 'Thân thiết rõ rệt, chủ động bày tỏ'],
} as const;

/** 页面和楼层编辑共用档位,只显示文字,不提供加减分或进度条。 */
export const NPC_AFFINITY_FIELDS = (['affinityInner', 'affinityOuter'] as const).map(key => ({
  key,
  label: key === 'affinityInner' ? 'Thiện cảm nội tâm' : 'Thái độ bên ngoài',
  options: [
    { value: '', label: 'Chưa rõ' },
    ...NPC_AFFINITY_LABELS[key].map((label, i) => ({ value: String(i - 2), label })),
  ],
}));

/** 拒绝百分制、小数、字符串和布尔值,不能把非法值截断成某个真实档位。 */
export function cleanNpcAffinityLevel(value: unknown): NpcAffinityLevel | null | undefined {
  if (value === null) return null;
  return typeof value === 'number' && Number.isInteger(value) && value >= -2 && value <= 2
    ? value as NpcAffinityLevel : undefined;
}

/** 下拉框的空选项表示未知,不是 Number('') 所得到的中性。 */
export function affinityLevelFromInput(value: string): NpcAffinityLevel | null | undefined {
  return cleanNpcAffinityLevel(value === '' ? null : Number(value));
}

/** 独立覆盖补丁;重复 add 只补未知,不能用复述覆盖已经建立的倾向。 */
export function applyNpcAffinity(target: NpcAffinity, patch: NpcAffinity, fillMissing = false): void {
  for (const { key } of NPC_AFFINITY_FIELDS) {
    const value = cleanNpcAffinityLevel(patch[key]);
    if (value !== undefined && (!fillMissing || target[key] == null)) target[key] = value;
  }
  if (typeof patch.affinityNote === 'string' && (!fillMissing || !target.affinityNote)) {
    target.affinityNote = patch.affinityNote.trim();
  }
}

/** 完整状态显示两侧(缺失为未知);楼层 delta 只显示本次真正提供的字段。 */
export function fmtNpcAffinity(npc: NpcAffinity, partial = false, includeNote = true): string {
  const hasLevels = NPC_AFFINITY_FIELDS.some(({ key }) => cleanNpcAffinityLevel(npc[key]) !== undefined);
  if (!hasLevels && !npc.affinityNote?.trim() && !(partial && npc.affinityNote === '')) return '';
  const parts: string[] = [];
  for (const { key, label } of NPC_AFFINITY_FIELDS) {
    const value = cleanNpcAffinityLevel(npc[key]);
    if (partial && value === undefined) continue;
    parts.push(`${label}: ${value == null ? 'Chưa rõ' : NPC_AFFINITY_LABELS[key][value + 2]}`);
  }
  if (includeNote && npc.affinityNote?.trim()) parts.push(`Ghi chú: ${npc.affinityNote.trim().replace(/\s*[\r\n]+\s*/g, ' ')}`);
  else if (includeNote && partial && npc.affinityNote === '') parts.push('Ghi chú thiện cảm: xóa trống');
  return parts.join('; ');
}

/** 只在确有好感记录时注入;估计不能变成读心、剧情事实或强制行为指令。 */
export const NPC_AFFINITY_BRIEFING = 'Thiện cảm nội tâm và thái độ bên ngoài là ước tính định tính năm mức đối với nhân vật chính, không phải điểm số chính xác hay sự thật đã định. Nội tâm là ước tính khuynh hướng thật, bên ngoài là cách đối xử tương đối ổn định; hai thứ độc lập và thường được giữ nguyên; một lần đổi giọng/cảm xúc không có nghĩa là quan hệ nhảy mức. Chưa rõ không có nghĩa là trung lập. Lấy cốt truyện rõ ràng và thiết lập nhân vật làm chuẩn; thiện cảm không đồng nghĩa với tình yêu, tin tưởng, phục tùng hay đồng ý; ước tính nội tâm không có nghĩa là nhân vật chính hay nhân vật khác biết, không được đọc suy nghĩ, vạch trần sự ngụy trang hay nhắc lại mức, cứ thể hiện tự nhiên theo góc nhìn. Ước tính là tổng kết cốt truyện đã có, không phải giới hạn trên hay lệnh cấm cho lượt này; quan hệ vẫn có thể tiếp tục phát triển hoặc chuyển hướng theo cốt truyện.';
