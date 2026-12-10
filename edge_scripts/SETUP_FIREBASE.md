# Quick Firebase Realtime Database Setup (Free Spark Plan)

1. Go to https://console.firebase.google.com → Create project → **Build → Realtime Database → Create Database** (Test mode).
2. Copy your Database URL (e.g. `https://aislebeam-demo-default-rtdb.firebaseio.com`).
3. Open **https://tk5309078-lgtm.github.io/aislebeam-3d-sim/** → click **☁️ Live IoT** on the top toolbar.
4. Paste the Database URL, switch mode to **Firebase Live**, and click **Kết nối** (or use **Demo Mode** immediately without Firebase).
5. Run the gateway & robot client scripts (Python 3 standard library; install `pyserial` only if reading COM port):
```bash
python edge_scripts/robot_throughput_client.py --robot Robot_01 --port 5005 --firebase https://<your-db>.firebaseio.com
python edge_scripts/warehouse_gateway.py --firebase https://<your-db>.firebaseio.com --robots 127.0.0.1:5005
```
6. Watch `/warehouse_kpi/beams` rotate the 3 wall beams and `/warehouse_kpi/robots` update 3D robot halos, KPI badges, and instant Watchdog alerts.
