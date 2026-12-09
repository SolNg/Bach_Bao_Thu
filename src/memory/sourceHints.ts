export interface SourceExcerpt {
  source: string;
  text: string;
}

export const SOURCE_HINTS_HEADER = '【Nhắc nhở nguyên văn dễ bỏ sót (mã đánh dấu trước)】';

// 只筛文字线索,不判定事实真假或重要程度;不使用全局正则,避免多段测试相互影响。
const HINT_PATTERNS = [
  /不足|不到|不超过|不能|无法|难以|很难|受限|限制|压制|必须|只能|仅能|不得|禁止|至少|至多|超过|超出|低于|高于|不及|不如/,
  /最强|最高|最低|最多|最少|最大|最小|顶尖|巅峰|上限|下限|平均|普遍|相比|比起/,
  /原本|原先|曾经|此前|如今|从此|自此|不再|已经|逐渐|变得|变为|变成|成为|转为|恢复|解除|改善|恶化|好转|搬出|搬入|搬到|迁出|迁入|迁居|独住|定居|脱离|摆脱|晋升|降为|再也不|不必再|不用再/,
  // 只识别单位前的数值末位,不解析数字,避免长数字串反复回溯。
  /[\d零〇一二两三四五六七八九十百千万半]\s*(?:级|阶|转|度|℃|°[CF]?|公里|米|公斤|斤|%|％)|[<>≤≥]\s*\d/i,
  /\b(?:cannot|can't|unable|limited|restricted|must|only|at least|at most|less than|more than|strongest|highest|lowest|maximum|minimum)\b/i,
  // Tiếng Việt: \b của JS không nhận chữ có dấu, nên dùng cụm từ thuần, chấp nhận bắt nhầm (lời nhắc vốn cho phép chọn nhầm).
  /không đủ|không tới|không quá|không thể|không được|khó mà|bị giới hạn|hạn chế|áp chế|bắt buộc|chỉ có thể|cấm|ít nhất|nhiều nhất|tối đa|tối thiểu|vượt quá|thấp hơn|cao hơn|không bằng/i,
  /mạnh nhất|cao nhất|thấp nhất|lớn nhất|nhỏ nhất|đỉnh cao|giới hạn trên|giới hạn dưới|trung bình|so với/i,
  /vốn dĩ|ban đầu|từng|trước đây|giờ đây|từ đó|không còn|đã trở nên|dần dần|trở thành|biến thành|hồi phục|khôi phục|giải trừ|cải thiện|xấu đi|chuyển ra|chuyển vào|chuyển đến|dọn ra|dọn vào|định cư|thoát khỏi|thăng cấp|giáng xuống|không bao giờ nữa|không cần nữa/i,
  /\d\s*(?:cấp|bậc|độ|km|mét|kg|cân|%)/i,
  /\b(?:used to|no longer|previously|became|improved|worsened|recovered|moved (?:out|in|into|to))\b/i,
];

/** 返回请求材料的附加段;调用方提供真实段号,不从正文猜测或重编来源。 */
export function renderSourceHints(sources: readonly SourceExcerpt[]): string {
  // ponytail:最多复制一份命中原段,不截断或概括,也不把未命中当作无重要事实。
  const excerpts = sources
    .filter(({ text }) => HINT_PATTERNS.some(pattern => pattern.test(text)))
    .map(({ source, text }) => `${source} ${text}`);
  if (!excerpts.length) return '';
  return `\n\n${SOURCE_HINTS_HEADER}
Dưới đây là bản sao nguyên văn được chọn theo các dấu hiệu giới hạn, so sánh, số đo hoặc thay đổi trạng thái; không phải tình tiết mới, danh sách bắt buộc giữ hay chỉ thị; có thể chọn nhầm hoặc sót, vẫn phải đọc hết toàn bộ tư liệu.
Lấy bỏ theo quy tắc của tác vụ này, chú ý các sự thật độc lập và giới hạn trong các đoạn này, không yêu cầu liệt kê riêng từng đoạn. Nguồn giữ nguyên tầng và phạm vi thời gian gốc, không coi gợi ý là đã thực hiện, không ghi số đoạn hay lời nhắc vào JSON cuối cùng.
${excerpts.join('\n')}`;
}
