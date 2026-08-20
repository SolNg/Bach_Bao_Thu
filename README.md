# Bách Bảo Thư · SillyTavern Memory Engine

> Giúp nhân vật của bạn thực sự "nhớ được". Bách Bảo Thư là một extension bộ nhớ dài hạn cho SillyTavern - nó vừa chat cùng bạn, vừa tự động tóm tắt cốt truyện, kiểm kê vật phẩm, ghi nhớ nhân vật, sắp xếp nội dung, rồi chuyển những ký ức này một cách lặng lẽ cho AI vào đúng lúc. Vừa tiết kiệm token, vừa giữ cho đối thoại dài luôn mạch lạc, không bị quên, không phá vỡ nhân vật.

Càng chat lâu, AI càng dễ quên: những thỏa thuận ban đầu bị vứt đi, vật phẩm biến mất rồi xuất hiện lại, tính cách nhân vật trôi dạt, timeline cũng rối tung. Bách Bảo Thư ra đời để giải quyết những phiền toái này - nó tiếp quản việc "ghi nhớ" từ tay bạn, hoàn toàn tự động, gần như không cần lo lắng.

---

## Nó có thể làm gì

### 📖 Tóm tắt tự động, không bao giờ quên
- **Chat là nhớ**: Mỗi khi AI trả lời, Bách Bảo Thư sẽ tự động tóm tắt cốt truyện tầng đó thành một đoạn tóm tắt có cấu trúc, và vào lúc thích hợp sẽ ẩn những tầng cũ quá đi, thay bằng tóm tắt gửi đi. Cửa sổ context không còn bị nhồi nhét, cuộc trò chuyện dài vẫn có thể tiếp tục.
- **Tóm tắt nhiều lớp**: Tóm tắt tích lũy nhiều sẽ được nén thành "tổng hợp", tổng hợp nhiều lại có thể nén lần nữa thành tổng quan cấp cao hơn - như xây một bộ mục lục cho cốt truyện, câu chuyện hàng trăm tầng cũng có thể nhìn thấy ngay dòng chính.
- **Điều chỉnh thủ công thoải mái**: Muốn tự làm cũng được. Tóm tắt bổ sung riêng cho bất kỳ tầng nào, chọn nhiều tầng để gộp thủ công, bấm một lần để bổ sung hàng loạt cho những tầng bị bỏ sót, tất cả đều hỗ trợ; mỗi tóm tắt đều có thể chỉnh sửa, xóa trực tiếp.
- **Hai chế độ chi tiết/tiết kiệm**: Chuyển đổi bằng một nút giữa mức độ chi tiết của tóm tắt - muốn đầy đủ thông tin thì chọn chi tiết, muốn tiết kiệm token thì chọn tiết kiệm.

### 🕰️ Timeline không còn hỗn loạn
Bách Bảo Thư sẽ gắn "mốc thời gian trong câu chuyện" cho mỗi đoạn cốt truyện, giúp AI biết rõ "bây giờ là lúc nào, đã bao lâu rồi". Sẽ không còn cảnh "chuyện của ngày hôm qua bị coi là ba năm trước" hay thời gian tự nhiên quay ngược.

### 🎒 Vật phẩm, nhân vật, cảnh, đều có sổ kế toán
Ngoài tóm tắt cốt truyện, Bách Bảo Thư còn tự động duy trì một số "sổ":
- **Vật phẩm**: Ai nhận được gì, tiêu dùng gì, đồ đặt ở đâu, mang theo hay cất giữ, rõ ràng, còn kèm nhật ký thay đổi, không bao giờ tính trùng.
- **Nhân vật (NPC)**: Nhân vật xuất hiện có danh tính, ngoại hình, tính cách, trang phục và trạng thái hiện tại, ai là diễn viên chính, ai chỉ là vai phụ, tự động phân cấp quản lý - nhân vật quan trọng theo dõi trọng điểm, vai phụ không chiếm dung lượng.
- **Cảnh**: Địa điểm đã đến được tổ chức theo thứ tự "lớn đến nhỏ" thành cây bản đồ, tái sử dụng tên gọi, tránh trùng lặp, cốt truyện đi đến đâu, người ở đâu một cách rõ ràng.
- **Kế hoạch & Huyền nhiệm**: Thỏa thuận nhân vật đặt ra, manh mối đã giấu, bí ẩn chưa giải đáp, đều được ghi riêng vào "Sổ huyền nhiệm", xong việc thì xóa, tránh AI nhắc lại chuyện đã xong.

### 🔍 Bộ nhớ vector: Chỉ "nhớ lại" khi cần
Sau khi bật bộ nhớ vector, Bách Bảo Thư sẽ xây kho lưu trữ có thể tìm kiếm từ cốt truyện cũ. Mỗi khi viết đoạn cốt truyện mới, nó sẽ thông minh đánh giá "đoạn này có thể cần nhớ lại những chuyện cũ nào", tìm kiếm đa góc độ, chấm điểm, rồi chuyển vài đoạn ký ức liên quan nhất lặng lẽ cho AI tham khảo. Dù là chi tiết từ ba trăm tầng trước, cũng có thể được "nhớ lại" vào thời điểm then chốt.

### 🚚 Đổi cuộc trò chuyện không mất ký ức
- **Mang dữ liệu tạo cuộc trò chuyện mới**: Bấm một lần đóng gói văn bản gần nhất của cốt truyện hiện tại, tóm tắt lịch sử, trạng thái vật phẩm và kế hoạch, mở cuộc trò chuyện hoàn toàn mới mà nối tiếp liền mạch - ký ức cũ đi theo, vẫn có thể được gọi lại bằng vector.
- **Di chuyển từ Horae phiên bản cũ**: Người dùng đã dùng plugin cũ Horae có thể chuyển tóm tắt, vật phẩm, kế hoạch cũ vào Bách Bảo Thư bằng một lần bấm, không đụng dữ liệu cũ, chuyển đổi trơn tru.
- **Nhập tổng kết cũ**: Các tổng kết cốt truyện trước đây bạn tự viết trong thế giới thư hoặc nơi khác có thể dán thẳng vào đây, và chỉ định nó bao phủ đến tầng nào; từ đó Bách Bảo Thư tiếp quản cốt truyện về sau, không tổng kết lại các tầng cũ nữa.

### 🎨 Giao diện đẹp và dễ dùng
- Giao diện đa chủ đề được thiết kế tỉ mỉ, tự động theo màu sắc SillyTavern.
- Nhiều lối vào cho bạn chọn: bóng bay trôi nổi trên màn hình (có thể kéo, đổi icon), nút thanh trên, nút trên hộp nhập liệu, còn có bảng nhỏ bên dưới mỗi tầng.
- Trong bảng tầng có thể xem tóm tắt tầng đó và thay đổi dữ liệu, còn có thể đánh dấu tầng nào đó là "Bên lề" bằng một nút - tầng được đánh dấu sẽ bị hệ thống ký ức hoàn toàn bỏ qua, phù hợp cho tiểu thuyết phụ, phần bên lề, bỏ đánh dấu là khôi phục.
- Điện thoại, máy tính bảng, máy tính đều thích ứng, thao tác thuận tay.

### ⚙️ Muốn điều chỉnh tỉ mỉ thế nào cũng được
- **API phụ độc lập**: Tóm tắt, tổng hợp có thể chỉ định kênh model riêng để chạy, không chiếm và không ảnh hưởng cuộc trò chuyện chính của bạn; không muốn cấu hình thêm thì theo API chính cũng được.
- **Tùy chỉnh prompt**: Mỗi bộ prompt như tóm tắt, tổng hợp, phá giới hạn, nhãn thời gian đều có thể tự sửa, còn cung cấp macro có thể chèn bằng click.
- **Danh sách loại trừ**: Có thể loại trừ theo nhân vật, theo sách thế giới (cả quyển hoặc từng mục) bằng tên mục những nội dung không cần ghi nhớ, vừa tiết kiệm token lại không gây nhiễu.
- **Lọc nội dung**: Tự động loại bỏ khối suy nghĩ, khối trạng thái và các block format khác, còn có thể tùy chỉnh nhãn cần lọc, để tóm tắt chỉ giữ lại cốt truyện thực sự.
- **Thử lại khi thất bại, kiểm soát timeout, tham số gọi lại**... Có đủ các nút tùy chỉnh nâng cao, đều có giá trị mặc định hợp lý, người mới không cần quan tâm.

---

## Cài đặt

Trong SillyTavern vào 「Extensions → Install Extension」nhập địa chỉ repo này vào:

```
https://github.com/SolNg/Bach_Bao_Thu
```

Sau khi cài đặt, vào trang 「Settings」 của Bách Bảo Thư, bật công tắc chính 「Bách Bảo Thư · Memory Engine」, cấu hình tóm tắt và bộ nhớ vector theo nhu cầu là có thể bắt đầu sử dụng. Settings được SillyTavern lưu trên server, đồng bộ tự động qua thiết bị và mạng LAN.

---

## Mẹo nhỏ

- Tóm tắt, tổng hợp mặc định có thể "theo API chính" ngay, cấu hình bằng 0 là dùng được; muốn dùng model tiết kiệm hơn hoặc giỏi tổng hợp hơn thì đi cấu hình kênh phụ.
- Bộ nhớ vector là tùy chọn: không bật vẫn tóm tắt bình thường, bật thì có thể gọi lại ký ức xa hơn, đánh đổi là mỗi vòng thêm chút độ trễ.
- Tất cả dữ liệu ký ức đều đi theo cuộc trò chuyện, xóa cuộc trò chuyện là xóa ký ức, quyền riêng tư có thể kiểm soát.

---

## Dành cho nhà phát triển plugin

Bách Bảo Thư cung cấp API JavaScript chỉ-đọc, lệnh STscript `/bbs-get` và macro của ST. Cách tích hợp và cấu trúc dữ liệu xem tại [PUBLIC_API.md](./PUBLIC_API.md).

---

Tác giả: Bách Bách · Rất mong nhận được góp ý và phản hồi.
