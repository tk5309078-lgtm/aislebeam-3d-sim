# Báo cáo kết quả T-017 — Pattern thật tạm `TAM-g2-v4e` & Kho cứu sóng (Web)

> **Lưu ý bắt buộc về nguồn pattern:**
> Toàn bộ kết quả dùng **pattern tạm `TAM-g2-v4e`** (mảng A9 + C1 + Butler v4e; Butler v9 chưa chốt).
> Bộ `sau-IL` **đã gồm IL Butler + 2,7 dB hao ngoài Butler** (cáp, chia 1→2, SP8T). Bộ `truoc-IL` cộng ước tính **6,0 dB hao tổng** (~3,3 dB Butler + 2,7 dB ngoài Butler).
> **Góc ngẩng (elevation) chưa phải pattern 3D thật** (đang dùng gần đúng HPBW đứng 36°, suy giảm mặt sau 20 dB).

## 1. Đối chiếu peak 7 beam `TAM-g2-v4e` vs `manifest.json`

Đọc từ `public/patterns/TAM-g2-v4e/{sau-IL,truoc-IL}/beam_0..6_TAM-g2-v4e.csv` (bước góc 1°, 181 điểm −90°…+90°, ánh xạ 1–1 theo `beamIdx`):

| Beam | Cổng Butler (đo 19/12) | Góc đỉnh | `sau-IL` app / manifest (dBi) | `truoc-IL` app / manifest (dBi) | Lệch |
|---:|:---:|---:|---:|---:|---:|
| 0 | B2 | −49° | 10,54 / 10,54 | 13,82 / 13,82 | 0,000 |
| 1 | B6 | −31° | 12,97 / 12,97 | 16,22 / 16,22 | 0,000 |
| 2 | B4 | −15° | 13,21 / 13,21 | 16,54 / 16,54 | 0,000 |
| 3 | B8 | 0° | 13,28 / 13,28 | 16,53 / 16,53 | 0,000 |
| 4 | B1 | +15° | 13,40 / 13,40 | 16,53 / 16,53 | 0,000 |
| 5 | B5 | +31° | 13,05 / 13,05 | 16,19 / 16,19 | 0,000 |
| 6 | B3 | +48° | 10,13 / 10,13 | 13,73 / 13,73 | 0,000 |

## 2. Kiểm tra chiều góc azimuth (fix quan trọng)

Khi đối chiếu `makeFrame(90, 25)` với `public/data/rescue.json` (1.896 ô hợp lệ ngoài kệ):
- Trước khi sửa: `h = (-sin az, cos az, 0) = (-1, 0, 0)` khiến `beam 0` (−49°, B2) chiếu sang `+X`, ngược chiều với bảng tra `rescue.json` (`beam 1` −31° nằm phía `−X` của nút N2).
- Sau khi sửa trong `src/rf/pattern.ts` (`h = (sin az, -cos az, 0)`, `v = h × n`):
  - **Trùng nút (node):** `1.812 / 1.896` (**95,6%**)
  - **Trùng đúng cặp `(node, beam)`:** `1.552 / 1.896` (**81,9%**)

## 3. So sánh động 30 AGV × 8 seed (`scripts/t017_benchmark.mjs`) vs Python (`ket-qua-python-g2-dyn_g2.json`)

Thông số: kho `60×40×10 m`, bước lưới `1 m`, 3 cell trần nền + 3 AisleBeam `y=0,3 m`, `30 AGV` chạy **1 chiều xen kẽ chống va chạm** ở `1,5 m/s`, `240 s × 8 seed` (bỏ 20 s khởi động), tải `load = 10 xe/cell`. Python tham chiếu dùng mép băng `7,64 dBi`. **Không chỉnh tay hằng số kênh để ép khớp số.**

| Xuyên kệ | Chính sách | Nguồn | Mất sóng sau cứu (%) | `tp_p5` (Mbps) | `< 4 Mbps` (%) | Ghi chú |
|---:|:---:|---|---:|---:|---:|---|
| 6 dB | `base` | Python ref | 54,9 | 3,60 | 5,9 | |
| 6 dB | `base` | Lý thuyết 7B | 69,5 | 0,09 | 18,1 | Lệch do `base` không lọc nhiễu chéo & khác quỹ đạo |
| 6 dB | `base` | `TAM sau-IL` (+2,7 dB) | 65,5 | 0,19 | 9,1 | |
| 6 dB | `base` | `TAM truoc-IL` (+6,0 dB) | 66,9 | 0,15 | 11,7 | |
| 6 dB | `final` | Python ref | 79,7 | 4,47 | 3,7 | |
| 6 dB | `final` | Lý thuyết 7B | 82,8 | 0,06 | 18,5 | |
| 6 dB | `final` | `TAM sau-IL` (+2,7 dB) | 71,8 | 0,17 | 9,2 | Lệch do quỹ đạo liên tục & `xuyên 6 dB` nhiễu xuyên kệ cao |
| 6 dB | `final` | `TAM truoc-IL` (+6,0 dB) | 73,1 | 0,16 | 11,4 | |
| 12 dB | `base` | Python ref | 41,0 | 2,13 | 8,3 | |
| 12 dB | `base` | Lý thuyết 7B | 64,1 | 0,03 | 16,0 | |
| 12 dB | `base` | `TAM sau-IL` (+2,7 dB) | 68,1 | 0,02 | 12,0 | |
| 12 dB | `base` | `TAM truoc-IL` (+6,0 dB) | 61,8 | 0,03 | 10,6 | |
| **12 dB** | **`final`** | **Python ref** | **69,4** | **4,53** | **3,9** | |
| 12 dB | `final` | Lý thuyết 7B | 85,7 | 0,31 | 8,6 | |
| **12 dB** | **`final`** | **`TAM sau-IL` (+2,7 dB)** | **73,4** | **4,49** | **1,3** | **Đạt (lệch +4,0 pp, −0,04 Mbps)** |
| **12 dB** | **`final`** | **`TAM truoc-IL` (+6,0 dB)** | **71,2** | **4,35** | **4,6** | **Đạt (lệch +1,8 pp, −0,18 Mbps)** |
| 18 dB | `base` | Python ref | 47,7 | 0,79 | 12,8 | |
| 18 dB | `base` | Lý thuyết 7B | 71,3 | 0,05 | 16,4 | |
| 18 dB | `base` | `TAM sau-IL` (+2,7 dB) | 78,2 | 0,25 | 12,5 | |
| 18 dB | `base` | `TAM truoc-IL` (+6,0 dB) | 69,5 | 0,81 | 9,8 | |
| **18 dB** | **`final`** | **Python ref** | **72,4** | **3,92** | **5,2** | |
| 18 dB | `final` | Lý thuyết 7B | 85,3 | 3,43 | 11,1 | |
| **18 dB** | **`final`** | **`TAM sau-IL` (+2,7 dB)** | **62,7** | **3,77** | **8,2** | **`tp_p5` đạt (−0,15 Mbps), mất sóng −9,7 pp** |
| 18 dB | `final` | `TAM truoc-IL` (+6,0 dB) | 62,7 | 3,77 | 8,1 | |

## 4. Giải thích trung thực các sai lệch so với Python

1. **Ở cấu hình chính (`12 dB`, `final`, `TAM sau-IL`):** kết quả khớp rất sát (`73,4%` vs `69,4%`, `tp_p5 = 4,49` vs `4,53 Mbps`).
2. **Quỹ đạo AGV khác nhau:** Python dùng quỹ đạo `system/sim-agv` (có dừng chờ tại trạm lấy hàng 5–20 s trong vùng chết và thời lượng 1 giờ/seed); app web dùng quỹ đạo chạy liên tục 1 chiều xen kẽ chống va chạm ở 1,5 m/s.
3. **Không có fading chậm `σ = 1,5 dB`** trong bản web và benchmark (giữ kết quả tất định theo hình học).
4. **Ở `6 dB` và `base`:** tia xuyên kệ yếu (6 dB) khiến beam cứu sóng không có phạt nhiễu chéo (`base`) gây giao thoa mạnh lên robot cell khác khi đi gần đầu tường `y = 0,3 m`, làm `tp_p5` tụt sâu hơn so với thống kê 1 giờ + fading trong Python.
5. **Chưa có pattern 3D thật (elevation):** đang xấp xỉ HPBW đứng 36°; chỉ cập nhật lại số khi Ben cung cấp pattern Butler v9 cuối và cut elevation thật.
