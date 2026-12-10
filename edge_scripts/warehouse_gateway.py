"""
Warehouse Gateway:
1. Sends sequenced UDP test traffic to target robot IP(s) for throughput & loss testing.
2. Reads 3 wall antenna beam angles (ANT_1, ANT_2, ANT_3) from Serial/COM
   (with built-in Butler mock sweep fallback when no hardware is attached).
3. Pushes /warehouse_kpi/beams to Firebase Realtime Database every 200ms.

Usage:
  python warehouse_gateway.py --firebase https://<your-db>.firebaseio.com --robots 127.0.0.1:5005
  python warehouse_gateway.py --firebase https://<your-db>.firebaseio.com --serial COM3 --baud 115200
"""
import argparse
import json
import socket
import struct
import threading
import time
import urllib.request

BUTLER_ANGLES = [-67.1, -41.1, -23.2, -7.6, 7.6, 23.2, 41.1, 67.1]


def push_beams(base_url: str, beams: dict) -> None:
    url = f"{base_url.rstrip('/')}/warehouse_kpi/beams.json"
    req = urllib.request.Request(
        url,
        data=json.dumps(beams).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="PUT",
    )
    try:
        with urllib.request.urlopen(req, timeout=1.5):
            pass
    except Exception as exc:
        print(f"[WARN] Firebase beams push failed: {exc}")


def udp_traffic_loop(targets: list[tuple[str, int]], target_mbps: float) -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    pkt_size = 1200
    payload_pad = b"\x55" * (pkt_size - 4)
    interval = (pkt_size * 8.0) / (max(0.5, target_mbps) * 1e6)
    seq = 0
    while True:
        pkt = struct.pack("!I", seq) + payload_pad
        seq = (seq + 1) & 0xFFFFFFFF
        for addr in targets:
            try:
                sock.sendto(pkt, addr)
            except OSError:
                pass
        time.sleep(interval)


def read_serial_angles(ser) -> dict | None:
    """Expects CSV or JSON line from STM32 MCU, e.g. '7.6,-23.2,41.1'."""
    if not ser or not ser.in_waiting:
        return None
    line = ser.readline().decode("utf-8", errors="ignore").strip()
    if not line:
        return None
    if line.startswith("{"):
        return json.loads(line)
    parts = [float(x) for x in line.split(",")[:3]]
    if len(parts) == 3:
        return {"ANT_1": parts[0], "ANT_2": parts[1], "ANT_3": parts[2]}
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--firebase", required=True, help="Firebase Realtime Database URL")
    parser.add_argument("--robots", nargs="*", default=["127.0.0.1:5005"], help="List of host:port targets")
    parser.add_argument("--mbps", type=float, default=25.0, help="Target UDP test traffic Mbps per robot")
    parser.add_argument("--serial", default="", help="Optional Serial/COM port for STM32 beam angles")
    parser.add_argument("--baud", type=int, default=115200, help="Serial baud rate")
    args = parser.parse_args()

    targets = []
    for item in args.robots:
        host, port = item.split(":")
        targets.append((host, int(port)))

    threading.Thread(target=udp_traffic_loop, args=(targets, args.mbps), daemon=True).start()
    print(f"[GW] Sending ~{args.mbps} Mbps UDP to {targets}")

    ser = None
    if args.serial:
        try:
            import serial  # pyserial (optional)
            ser = serial.Serial(args.serial, args.baud, timeout=0.05)
            print(f"[GW] Reading antenna angles from {args.serial} @ {args.baud}")
        except Exception as exc:
            print(f"[GW] Serial unavailable ({exc}); falling back to mock Butler sweep.")

    tick = 0
    while True:
        beams = read_serial_angles(ser)
        if not beams:
            beams = {
                "ANT_1": BUTLER_ANGLES[tick % 8],
                "ANT_2": BUTLER_ANGLES[(tick + 3) % 8],
                "ANT_3": BUTLER_ANGLES[(tick + 5) % 8],
            }
        push_beams(args.firebase, beams)
        tick += 1
        time.sleep(0.2)


if __name__ == "__main__":
    main()
