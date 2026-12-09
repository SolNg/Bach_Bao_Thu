# Bách Bảo Thư · Bộ máy ký ức cho SillyTavern

> Giúp nhân vật của bạn thật sự "nhớ được". Bách Bảo Thư là một extension ký ức dài hạn cho SillyTavern — nó vừa trò chuyện cùng bạn, vừa lặng lẽ chỉnh lý cốt truyện thành tóm tắt, kiểm kê vật phẩm, ghi nhớ những nhân vật đã xuất hiện, sắp xếp đầu đuôi câu chuyện, rồi vào đúng lúc cần thiết mới khẽ đưa những ký ức ấy cho AI. Vừa tiết kiệm token, vừa giữ cho các cuộc hội thoại dài luôn liền mạch, không quên trước quên sau, không vỡ nhân vật.

Chat càng lâu thì AI càng dễ quên: những giao hẹn từ đầu bị bỏ ra sau đầu, vật phẩm biến mất rồi lại xuất hiện, tính cách nhân vật trôi dạt, dòng thời gian thì rối tung. Bách Bảo Thư sinh ra để giải quyết đúng những phiền toái đó — nó tiếp quản việc "ghi nhớ" từ tay bạn, chạy hoàn toàn tự động, gần như không cần bạn bận tâm.

---

## Nó làm được gì

### 📖 Tự động tóm tắt, không bao giờ quên
- **Vừa chat vừa ghi**: mỗi khi AI trả lời xong, Bách Bảo Thư sẽ tự chỉnh lý cốt truyện của tầng đó thành một đoạn tóm tắt có cấu trúc, và vào lúc thích hợp thì ẩn bớt các tầng chính văn quá cũ, gửi tóm tắt thay cho chúng. Cửa sổ ngữ cảnh không còn bị nhồi đầy, hội thoại dài vẫn cứ tiếp tục được.
- **Tổng kết nhiều tầng**: tóm tắt tích đủ nhiều sẽ được nén thành "tổng kết", tổng kết nhiều thêm nữa lại có thể nén lần hai thành bản tổng quan ở tầng cao hơn — như dựng sẵn một mục lục cho cốt truyện, câu chuyện vài trăm tầng vẫn nhìn ra mạch chính chỉ trong một cái liếc.
- **Tự chỉnh thoải mái**: muốn tự tay làm cũng được. Bổ sung tóm tắt riêng cho bất kỳ tầng nào, chọn nhiều mục để tự gộp, bấm một cái là bổ sung hàng loạt cho những tầng bị bỏ sót — tất cả đều có; mỗi tóm tắt đều sửa và xóa được trực tiếp.
- **Hai mức chi tiết / ngắn gọn**: đổi mức chi tiết của tóm tắt chỉ bằng một nhấn — cần đầy đủ thông tin thì chọn chi tiết, muốn tiết kiệm token thì chọn ngắn gọn.

### 🕰️ Dòng thời gian hết loạn
Bách Bảo Thư sẽ gắn mốc "thời gian trong truyện" cho từng đoạn cốt truyện, để AI biết rõ "bây giờ là lúc nào, đã trôi qua bao lâu". Sẽ không còn cảnh "chuyện hôm qua bị hiểu thành ba năm trước" hay thời gian tự dưng chạy ngược.

### 🎒 Vật phẩm, nhân vật, bối cảnh — thứ nào cũng có sổ sách
Ngoài tóm tắt cốt truyện, Bách Bảo Thư còn tự duy trì mấy quyển "sổ cái":
- **Vật phẩm**: ai lấy được gì, tiêu hao gì, đồ để ở đâu, mang theo người hay gửi lại — rõ ràng rành mạch, còn kèm nhật ký biến động, tuyệt đối không kết toán trùng.
- **Nhân vật (NPC)**: thân phận, ngoại hình, tính cách, trang phục và trạng thái hiện tại của những người đã xuất hiện; ai là vai chính cốt lõi, ai chỉ là người qua đường — tự động phân cấp quản lý, nhân vật quan trọng thì theo dõi sát, vai quần chúng thì không chiếm chỗ.
- **Hồ sơ đời sống**: ghi lại sở thích, thói quen và tình hình gần đây mà nhân vật chính và các nhân vật trọng yếu đã nói rõ hoặc chính văn đã hé lộ; mỗi mục đều ghi rõ thuộc về ai, không suy ra thói quen chỉ từ một lần hành động. Chỉ tham khảo khi liên quan, không gộp lẫn giữa các nhân vật; các ghi chép cũ mặc định vẫn thuộc nhân vật chính, có thể sửa lại ở trang nhân vật.
- **Thiện cảm nội tâm và thái độ bên ngoài**: AI tóm tắt ước tính riêng khuynh hướng bên trong và cách đối xử bên ngoài của nhân vật với bạn, mỗi thứ diễn đạt bằng năm mức chữ, kèm thêm mức "Chưa rõ" và một câu ghi chú. Mặc định giữ nguyên, không cộng trừ điểm theo lượt; chỉ điều chỉnh khi có căn cứ mới đủ thuyết phục — cứng miệng, khách sáo hay cảm xúc nhất thời không có nghĩa là tình cảm đã thay đổi. Trang nhân vật cho xem và chỉnh tay, bảng theo tầng truy vết được các lần sửa, tạo cuộc trò chuyện mới kèm dữ liệu cũng giữ lại. Nếu không muốn chạy song song với hệ thống thiện cảm có sẵn trong thẻ nhân vật, có thể tắt chèn thiện cảm trong danh sách nhân vật ở Cài đặt → Cài đặt chèn (việc ghi chép và hiển thị ở trang nhân vật không bị ảnh hưởng).
- **Hiểu biết của nhân vật về bạn**: mỗi nhân vật có một "danh sách hiểu biết" riêng, ghi lại những gì nhân vật đó biết (hoặc tưởng là biết) về bạn qua cốt truyện — tên, thân thế, trải nghiệm, bí mật, sở thích. Chuyện riêng chưa từng được ghi và cốt truyện chưa từng nhắc tới thì mặc định nhân vật đó không biết, tránh việc nhân vật dựa vào thiết lập hay World Info mà biết tuốt về bạn; bị lừa thì ghi theo nhận thức sau khi bị lừa, tới lúc bị vạch trần mới sửa lại mục gốc. Nhân vật nào có ghi chép thì thẻ của họ sẽ hiển thị luôn hai mục gần nhất, bấm mở (hoặc bấm nút bóng đèn) để xem toàn bộ và thêm/sửa/xóa thủ công (những chuyện người quen lâu năm đã biết từ trước có thể tự bổ sung). Mặc định bật, có thể tắt ở Cài đặt → Cài đặt chèn; tắt rồi thì không ghi và không gửi nữa, danh sách sẵn có vẫn được giữ.
- **Bối cảnh**: những địa điểm đã đi qua được tổ chức thành một cây bản đồ theo cấp "từ lớn tới nhỏ", dùng lại cách đặt tên và tránh trùng lặp; cốt truyện đi tới đâu, người đang ở đâu đều thấy ngay.
- **Kế hoạch và huyền niệm**: những giao hẹn nhân vật đã lập, những phục bút đã gieo, những bí ẩn chưa lời giải đều được ghi riêng vào "sổ huyền niệm"; xong việc thì kết toán, tránh chuyện AI đem việc đã làm xong ra nói lại lần nữa.

### 🔍 Ký ức vectơ: cần thì mới "nhớ ra"
Khi bật ký ức vectơ, Bách Bảo Thư sẽ dựng cốt truyện đã qua thành một kho ký ức tìm kiếm được. Mỗi lần viết tiếp cốt truyện mới, nó sẽ tự phán đoán "đoạn này có thể cần nhớ lại những chuyện cũ nào", tìm kiếm từ nhiều góc độ, chấm điểm sắp xếp tinh, rồi khẽ đưa vài đoạn ký ức cũ liên quan nhất cho AI tham khảo. Kể cả một chi tiết từ ba trăm tầng trước cũng có thể được "nhớ ra" vào đúng lúc then chốt.

### 🚚 Đổi cuộc trò chuyện mà không mất ký ức
- **Tạo cuộc trò chuyện mới kèm dữ liệu**: một nhấn là đóng gói chính văn gần nhất, tóm tắt đã qua, trạng thái vật phẩm và kế hoạch của cốt truyện hiện tại, rồi mở một cuộc trò chuyện hoàn toàn mới để chat tiếp liền mạch — ký ức cũ đi theo, và vẫn truy hồi vectơ được.
- **Di chuyển từ Horae bản cũ**: người dùng từng xài plugin cũ Horae có thể chuyển tóm tắt, vật phẩm, kế hoạch cũ sang Bách Bảo Thư chỉ bằng một nhấn, không đụng tới dữ liệu gốc, chuyển đổi mượt mà.
- **Nhập tổng kết cũ**: các tổng kết cốt truyện bạn từng tự viết trong World Info hay nơi khác có thể dán thẳng vào đây, kèm chỉ định nó bao phủ tới tầng nào; từ đó Bách Bảo Thư tiếp quản phần cốt truyện về sau và không tổng kết lại các tầng cũ nữa.

### 🎨 Giao diện vừa đẹp vừa tiện
- Giao diện nhiều chủ đề được thiết kế kỹ, tự động ăn theo bảng màu của SillyTavern.
- Nhiều lối vào để bạn chọn: nút nổi trên màn hình (kéo được, đổi biểu tượng được), nút trên thanh trên cùng, nút phía trên ô nhập, và cả bảng nhỏ ngay dưới mỗi tầng.
- Trong bảng theo tầng bạn có thể xem tóm tắt và biến động dữ liệu của tầng đó, đồng thời đánh dấu một tầng là "ngoại truyện" chỉ bằng một nhấn — tầng được đánh dấu sẽ bị hệ thống ký ức bỏ qua hoàn toàn, hợp cho các tiểu phẩm và ngoại truyện; bỏ đánh dấu là khôi phục lại.
- Điện thoại, máy tính bảng, máy tính đều dùng được và thao tác thuận tay.

### ⚙️ Muốn tinh chỉnh tới đâu cũng được
- **API phụ riêng**: tóm tắt và tổng kết có thể chỉ định một kênh mô hình riêng để chạy, không chiếm dụng và cũng không quấy rầy hội thoại chính của bạn; không muốn cấu hình thêm thì cứ dùng theo API chính.
- **Prompt tùy chỉnh**: từng bộ prompt cho tóm tắt, tổng kết, phá giới hạn, nhãn thời gian... đều tự sửa được, lại còn có sẵn các macro bấm là chèn.
- **Danh sách loại trừ**: có thể loại bỏ những nội dung không cần ghi nhớ theo nhân vật, theo cả quyển World Info hoặc theo tên mục — vừa tiết kiệm token vừa đỡ nhiễu.
- **Làm sạch nội dung**: tự động loại bỏ chuỗi suy nghĩ, thanh trạng thái và các khối định dạng khác, đồng thời cho phép tự khai báo nhãn cần làm sạch, để tóm tắt chỉ giữ lại đúng phần cốt truyện.
- **Thử lại khi lỗi, kiểm soát thời gian chờ, tham số truy hồi**... các núm vặn nâng cao đều có đủ, và đều đã có giá trị mặc định hợp lý nên người mới không cần đụng tới.

---

## Cài đặt

Vào mục "Extensions → Install extension" của SillyTavern rồi điền địa chỉ kho này:

```
https://github.com/SolNg/Bach_Bao_Thu
```

Cài xong thì mở trang "Cài đặt" của Bách Bảo Thư, bật công tắc tổng "Bách Bảo Thư · Bộ máy ký ức", cấu hình phần tóm tắt và ký ức vectơ theo nhu cầu là dùng được. Thiết lập được lưu cùng SillyTavern trên máy chủ nên tự đồng bộ giữa các thiết bị và trong cùng mạng nội bộ.

---

## Mẹo nhỏ

- Tóm tắt và tổng kết mặc định có thể "dùng theo API chính" ngay, không cần cấu hình gì cũng chạy được; muốn dùng mô hình rẻ hơn hoặc giỏi chỉnh lý hơn thì hãy cấu hình kênh phụ.
- Ký ức vectơ là tùy chọn: không bật thì vẫn tóm tắt bình thường, bật lên thì truy hồi được cả những ký ức xa hơn, đổi lại mỗi lượt tốn thêm một chút độ trễ.
- Mọi dữ liệu ký ức đều đi theo cuộc trò chuyện, xóa cuộc trò chuyện là xóa ký ức, nên quyền riêng tư nằm trong tầm kiểm soát của bạn.

---

## Dành cho nhà phát triển plugin

Bách Bảo Thư cung cấp API JavaScript chỉ-đọc, lệnh STscript `/bbs-get` và macro của ST. Cách tích hợp cùng cấu trúc dữ liệu xem tại [PUBLIC_API.md](./PUBLIC_API.md).

---

Tác giả: Bách Bách (柏柏) · Bản dịch tiếng Việt: [SolNg/Bach_Bao_Thu](https://github.com/SolNg/Bach_Bao_Thu) · Rất mong nhận được góp ý và phản hồi.
