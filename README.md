# AisleBeam5G · Studio Mô phỏng 3D (GĐ1 · T-015)

Phần mềm web 3D kiểu Revit thu gọn kết hợp bộ tính trường RF kiểu HFSS (TypeScript + Three.js + Vite + Web Worker), bám sát thông số kênh và anten bản **v7 + Taper B** của nhóm AisleBeam5G (REV WIC 2026).

🌐 **Web live:** https://tk5309078-lgtm.github.io/aislebeam-3d-sim/

## Tính năng Giai đoạn 1 (đã hoàn thành)
- **Nền tảng:** TypeScript + Three.js (Vite), toàn bộ tính toán dò tia chạy trong **Web Worker** (~0.3–1.2 s cho lưới 0.5 m, giữ giao diện 60+ FPS).
- **Mô hình Nhà kho 60 × 40 × 10 m:** 12 dãy kệ `1.2 × 28 × 8 m` (`x0 = 4, 8.5, …, 53.5 m`, `y = 5–33 m`), 11 lối đi rộng `3.3 m`, sàn/tường bê tông.
- **Công cụ kiểu Revit:** Chọn/kéo bằng Gizmo (`M`), xoay 90° (`R`), thêm kệ/anten, copy (`Ctrl+C/V`), xoá (`Del`), **nhân mảng đều** theo `dX/dY`, snap lưới `0.5 m`, Undo/Redo (`Ctrl+Z/Y`, 60 bước), 4 góc nhìn (3D, Mặt bằng, Tường AB, Dọc lối), bảng thuộc tính chỉnh kích thước/toạ độ/vật liệu/suy hao xuyên & phản xạ.
- **Hệ thống anten & Beam 3D:** 3 nút **AisleBeam 2×8** (`x = 11.35 / 29.35 / 47.35 m`, cao `9.5 m`, chúc `25°`, 8 beam Butler `±7.6° / ±23.2° / ±41.1° / ±67.1°`, hỗ trợ **Taper B −5.4 dB** và **Đều v7 −4.5 dB**) + 3 **Small cell trần** (`g_ceil`) để chuyển đổi so sánh.
- **Bộ tính RF & Bản đồ nhiệt HFSS:** Tia trực tiếp + phản xạ sàn (8 dB) + phản xạ kệ bậc 1–2 trong lối đi (6 dB) + suy hao xuyên kệ (12 dB, chỉnh được 4–30 dB). Bản đồ nhiệt RSRP / SINR / Throughput / Nút / Beam tại `z = 0.5 m` (lưới `0.5 m`), thang màu chỉnh được min/max, công cụ **◎ Đo tia** (`Shift+Click`) vẽ các tia tới điểm click.
- **30 AGV & Beam Steering theo slot (NCR Rel-18):** 30 AGV chạy dọc lối đi `~2 m/s`, mỗi slot mỗi nút bật beam SSB mạnh nhất cho AGV đang phục vụ, có chế độ chạy chậm (`0.1×–2.5×`) & tạm dừng.
- **Lưu/mở `.json` & Xuất ảnh PNG.**

## Kiểm chứng khớp bản Python v7 (`ref/sim/sim7.py`, `sim6.py`)
| Phương án | Phủ SINR > 10 dB | SINR 5% xấu nhất | Tput 5% (30 AGV) |
| :--- | :---: | :---: | :---: |
| **3 AisleBeam (App 3D – Đều v7)** | **90.8%** *(Python: 91%)* | **7.2 dB** *(Python: 7.6 dB)* | **11.9 Mbps** *(Python: 11.8 Mbps)* |
| **3 AisleBeam (App 3D – Taper B)** | **90.8%** | **7.2 dB** | **11.9 Mbps** |
| **3 Cell trần (App 3D)** | **85.4%** *(Python: 85%)* | **0.2 dB** *(Python: 0.2 dB)* | **4.2 Mbps** *(Python: 4.2 Mbps)* |

## Chạy cục bộ
```bash
npm install
npm run dev      # phát triển
npm run build    # kiểm tra TypeScript + build dist/
```
