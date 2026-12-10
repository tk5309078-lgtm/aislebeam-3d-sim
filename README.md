# AisleBeam5G · Studio Mô phỏng 3D (GĐ1 + GĐ2 · T-015 & T-016)

Phần mềm web 3D kiểu Revit thu gọn kết hợp bộ tính trường RF kiểu HFSS (**TypeScript + Three.js + Vite + Web Worker**), phục vụ thuyết minh, video vòng 1 và demo bán kết nhóm AisleBeam5G (REV WIC 2026).

🌐 **Web live:** https://tk5309078-lgtm.github.io/aislebeam-3d-sim/

## 1. Ba mô hình mẫu (chuyển nhanh trên thanh công cụ)
| Mô hình | Kích thước | Nội dung | Anten mặc định & Đối chứng | Lưới · Tốc độ |
| :--- | :---: | :--- | :--- | :---: |
| **Nhà kho** | `60 × 40 × 10 m` | 12 dãy kệ (`1.2×28×8 m`), 11 lối đi `3.3 m`, 30 AGV | 3 AisleBeam tường đầu dãy kệ (chúc 25°) vs 3 Cell trần | `0.5 m` (~0.3–0.9 s) |
| **Phân xưởng** | `96 × 48 × 12 m` | 2 nhịp thép `24 m`, cột `0.4 m` bước `6 m`, 4 dây chuyền (CNC, robot hàn, băng tải), 2 cầu trục `9 m`, 6 kệ vật tư, 20 AMR | 4 AisleBeam gắn cột giữa (`7.5 m` < cầu trục) vs 4 Cell trần | `0.75 m` (~0.6 s) |
| **Cảng hàng hoá** | `300 × 200 m` (ngoài trời) | 6 block container `120×16 m` (4–5 tầng, chắn ≥ 35 dB), lối xe `25 m`, 6 cột đèn `30 m`, 2 cẩu RTG `25 m`, 20 xe đầu kéo (`UE 1.8 m`) | 4 AisleBeam cột đèn `30 m` chiếu dọc 4 lối xe vs 1 Trạm Macro `30 m` | `2.0 m` (~1.0 s) |

## 2. Công cụ kiểu Revit & Mô phỏng RF kiểu HFSS
- **Góc nhìn & Mặt cắt:** `3D`, `Mặt bằng`, `Mặt đứng trước`, `Mặt đứng bên`, `Tường AB`, `Dọc lối` + thanh trượt **Cắt độ cao Z**.
- **Dựng hình & Chỉnh sửa:** Thư viện đối tượng (kệ, máy CNC, container 40ft, cột thép, tường, AisleBeam, cell trần), Gizmo kéo (`M`), xoay 90° (`R`), copy (`Ctrl+C/V`), **nhân mảng đều** (`dX/dY`), xoá (`Del`), **chọn nhiều** (`Ctrl+Click`), snap `0.5 m`, Undo/Redo 60 bước (`Ctrl+Z/Y`), **đo khoảng cách** (`📏 Đo m`).
- **Bộ tính RF (Web Worker):** Đúng thông số `ref/sim/ana.py` & `rt.py` (`3.8 GHz`, `100 MHz`, `NF 9 dB`, Butler 8 beam `±7.6/±23.2/±41.1/±67.1°`, hỗ trợ **Taper B −5.4 dB**, **Đều v7 −4.5 dB**, và **nạp file CSV HFSS**).
- **Bản đồ nhiệt & So sánh A/B:** RSRP / SINR / Throughput / Nút / Beam, công cụ **◎ Đo tia** (`Shift+Click`), **Lưu A / Lưu B** kèm bảng chênh lệch KPI và **Bản đồ hiệu (B − A)** phân kỳ.
- **Xuất / Lưu:** Lưu & mở dự án `.json`, xuất ảnh **PNG**, xuất **CSV bản đồ nhiệt**.

## 3. Chạy cục bộ
```bash
npm install
npm run dev      # phát triển
npm run build    # kiểm tra TypeScript + build dist/
```
