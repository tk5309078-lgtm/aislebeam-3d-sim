"""
Lightweight UDP Throughput & Packet-Loss Client for AGV/AMR Robots.
Measures real-time Mbps & sequence-based packet loss every 250ms and pushes
JSON telemetry to Firebase Realtime Database: /warehouse_kpi/robots/<ROBOT_ID>.

Usage:
  python robot_throughput_client.py --robot Robot_01 --port 5005 --firebase https://<your-db>.firebaseio.com
"""
import argparse
import json
import socket
import struct
import time
import urllib.request


def classify(tput_mbps: float, loss_pct: float) -> str:
    if tput_mbps < 5.0 or loss_pct > 10.0:
        return "UNSTABLE"
    if tput_mbps < 20.0 or loss_pct >= 1.0:
        return "DEGRADED"
    return "STABLE"


def push_firebase(base_url: str, robot_id: str, payload: dict) -> None:
    url = f"{base_url.rstrip('/')}/warehouse_kpi/robots/{robot_id}.json"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="PUT",
    )
    try:
        with urllib.request.urlopen(req, timeout=1.5):
            pass
    except Exception as exc:
        print(f"[WARN] Firebase push failed: {exc}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--robot", default="Robot_01", help="Robot ID (e.g. Robot_01)")
    parser.add_argument("--port", type=int, default=5005, help="UDP listen port")
    parser.add_argument("--firebase", required=True, help="Firebase Realtime Database URL")
    parser.add_argument("--rssi", type=float, default=-58.0, help="Fallback RSSI dBm")
    args = parser.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("0.0.0.0", args.port))
    sock.settimeout(0.05)

    print(f"[{args.robot}] Listening UDP :{args.port} -> {args.firebase}")
    win_start = time.monotonic()
    win_bytes = 0
    win_pkts = 0
    first_seq = None
    last_seq = None

    while True:
        try:
            data, _ = sock.recvfrom(65535)
            win_bytes += len(data)
            win_pkts += 1
            if len(data) >= 4:
                (seq,) = struct.unpack("!I", data[:4])
                if first_seq is None:
                    first_seq = seq
                last_seq = seq
        except socket.timeout:
            pass

        now = time.monotonic()
        dt = now - win_start
        if dt >= 0.25:
            tput_mbps = (win_bytes * 8.0) / (dt * 1e6)
            if first_seq is not None and last_seq is not None and last_seq >= first_seq:
                expected = (last_seq - first_seq) + 1
                lost = max(0, expected - win_pkts)
                loss_pct = (lost / max(1, expected)) * 100.0
            else:
                loss_pct = 100.0 if win_pkts == 0 else 0.0

            payload = {
                "throughput_mbps": round(tput_mbps, 2),
                "packet_loss_pct": round(loss_pct, 2),
                "rssi_dbm": round(args.rssi, 1),
                "status": classify(tput_mbps, loss_pct),
                "updated_at": round(time.time(), 3),
            }
            push_firebase(args.firebase, args.robot, payload)
            print(f"[{args.robot}] {payload['throughput_mbps']:5.1f} Mbps | loss {payload['packet_loss_pct']:4.1f}% | {payload['status']}")

            win_start = now
            win_bytes = 0
            win_pkts = 0
            first_seq = None
            last_seq = None


if __name__ == "__main__":
    main()
