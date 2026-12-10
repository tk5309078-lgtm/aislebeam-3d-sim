# AisleBeam5G · App Mô phỏng Nhà kho 3D (T-015)

Ứng dụng web 3D (Three.js) minh hoạ hệ thống **AisleBeam5G** trong nhà kho tự động hoá có AGV (REV WIC 2026), bám sát thông số hình học và mô hình kênh từ `report-v7` (`rt.py`, `sim7.py`).

## Giai đoạn 1 (Hiện tại)
- Khung ứng dụng web tĩnh Three.js (chạy trực tiếp trên GitHub Pages, không cần bước build).
- Nhà kho `60 × 40 × 10 m`, sàn bê tông có lưới & vạch 11 lối đi rộng `3.3 m`.
- 12 dãy kệ chứa hàng kim loại (`1.2 × 28 × 8 m`, `x0 = 4, 8.5, …, 53.5 m`, `y = 5…33 m`).
- 3 nút **AisleBeam** gắn tường đầu dãy kệ (`x = 11.35 / 29.35 / 47.35 m`, `y = 0.3 m`, cao `9.5 m`, chúc `25°`) kèm tia trục chính.
- 3 **Small cell trần** (`y = 19.0 m`, cao `9.5 m`) để chuyển đổi so sánh trực quan.
- 4 góc nhìn camera preset (Toàn cảnh 3D, Từ trên xuống, Tường AisleBeam, Dọc lối đi).

## Các giai đoạn tiếp theo
- **Giai đoạn 2:** Vẽ 8 búp sóng Butler 3D (taper B) mỗi nút + 30 AGV di chuyển theo lối đi (~2 m/s).
- **Giai đoạn 3:** Lập lịch theo slot, tra cứu SINR/throughput từ dữ liệu `ref/sim/sim7.py`, HUD so sánh AisleBeam ↔ 3 cell trần.
- **Giai đoạn 4:** Quay video 30–60 s phục vụ hồ sơ vòng 1.
