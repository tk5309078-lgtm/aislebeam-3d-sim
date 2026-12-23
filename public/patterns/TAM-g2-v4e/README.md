# Pattern TẠM: mảng FR4 g2 (A9 + mạch C1) + Butler v4e (7 beam)

**Bản TẠM.** Butler cuối (v9 FR4) chưa chốt. Khi chốt, Ben ghép lại g2 với S-parameter Butler cuối rồi chạy lại
`python tools/app-pattern/export_pattern_for_app.py <result.json> system/app-3d/pattern-<tên-mới> --tag <tên-mới>`; cấu trúc thư mục và tên cột không đổi.

- `sau-IL/beam_0..6_TAM-g2-v4e.csv`: gain (dBi) theo azimuth −90…90° bước 1°, f0 = 3,8 GHz, 1 W vào cổng Butler, đã trừ mạch C1 + Butler v4e + SMA (mỗi beam trừ IL của chính nó, dịch phẳng, gần đúng). Chưa gồm hao ngoài Butler 2,7 dB (cáp, chia, SP8T).
- `truoc-IL/…`: chỉ mảng + mạch C1, trước Butler.
- `manifest.json`: đỉnh, gain, IL, cổng Butler của từng beam.
- Nguồn: `data/antenna/real/mang-20261221-a9-c1-2x8-7beam/result.json` (HFSS 2018.2, mô phỏng, chưa đo).
- Một cắt azimuth φ = 0° (trung bình 2 phân cực); góc đứng app dùng công thức giả.

Hướng dẫn dùng trong app: `docs/T-017-antigravity.md`.
