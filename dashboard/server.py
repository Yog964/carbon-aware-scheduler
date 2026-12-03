import http.server
import socketserver
import json
import subprocess
import os
import csv
import time
import threading

PORT = 8080
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(DIRECTORY, ".."))
sim_process = None
custom_process = None

def _is_running(proc):
    return proc is not None and proc.poll() is None

class ReuseAddrTCPServer(socketserver.TCPServer):
    allow_reuse_address = True

class SimulationHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def _read_json_body(self):
        content_length = int(self.headers.get('Content-Length', 0))
        if content_length <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(content_length))
        except Exception:
            return {}

    def do_POST(self):
        global sim_process, custom_process
        if self.path == '/api/start':
            if not _is_running(sim_process):
                body = self._read_json_body()
                params = []
                if body:
                    total = str(body.get('total_tasks', 500))
                    rate = str(body.get('rate', 0.0))
                    delay = str(body.get('delay', 10))
                    params = [total, rate, delay]
                
                exe_path = os.path.join(PROJECT_ROOT, "build", "CarbonGrid.exe")
                if os.path.exists(exe_path):
                    sim_process = subprocess.Popen([exe_path] + params, cwd=PROJECT_ROOT)
                    self.send_json_response({"status": "started", "args": params})
                else:
                    self.send_json_response({"error": "Executable not found. Build first."}, 404)
            else:
                self.send_json_response({"status": "already_running"})
        elif self.path == '/api/stop':
            if _is_running(sim_process):
                sim_process.terminate()
                self.send_json_response({"status": "stopped"})
            else:
                self.send_json_response({"status": "not_running"})
        elif self.path == '/api/custom/start':
            if _is_running(custom_process):
                custom_process.terminate()
                try:
                    custom_process.wait(timeout=2)
                except Exception:
                    pass

            body = self._read_json_body()
            nodes = body.get('nodes', [])
            workload = body.get('workload', {})
            if not nodes:
                self.send_json_response({"error": "At least one node is required."}, 400)
                return

            exe_path = os.path.join(PROJECT_ROOT, "build", "CarbonGrid.exe")
            if not os.path.exists(exe_path):
                self.send_json_response({"error": "Executable not found. Build first."}, 404)
                return

            data_dir = os.path.join(DIRECTORY, "data")
            os.makedirs(data_dir, exist_ok=True)
            nodes_csv = os.path.join(data_dir, "custom_nodes.csv")
            cfg_path = os.path.join(data_dir, "custom_run.cfg")
            metrics_json = os.path.join(data_dir, "custom_metrics.json")

            # Remove stale metrics before launching
            if os.path.exists(metrics_json):
                try:
                    os.remove(metrics_json)
                except Exception:
                    pass

            with open(nodes_csv, 'w', newline='') as f:
                writer = csv.writer(f)
                writer.writerow(['node_id', 'region_id', 'cpu_capacity', 'ram_capacity_gb', 'pue', 'is_available'])
                for idx, n in enumerate(nodes):
                    node_id = str(n.get('node_id') or f'custom_node_{idx + 1}').replace(',', '_')
                    region_id = str(n.get('region_id') or 'region_us_east')
                    cpu = float(n.get('cpu_capacity', 32))
                    ram = float(n.get('ram_capacity', 64))
                    pue = float(n.get('pue', 1.2))
                    avail = 1 if n.get('is_available', True) else 0
                    writer.writerow([node_id, region_id, cpu, ram, pue, avail])

            cfg_lines = [
                f"nodes_file={os.path.relpath(nodes_csv, PROJECT_ROOT).replace(os.sep, '/')}",
                "carbon_file=data/carbon/carbon_intensity.csv",
                "metrics_file=dashboard/data/custom_metrics.json",
                f"total_tasks={int(workload.get('total_tasks', 200))}",
                f"arrival_rate={float(workload.get('arrival_rate', 40))}",
                f"delay_ms={int(workload.get('delay_ms', 25))}",
                f"cpu_min={float(workload.get('cpu_min', 2))}",
                f"cpu_max={float(workload.get('cpu_max', 8))}",
                f"ram_min={float(workload.get('ram_min', 4))}",
                f"ram_max={float(workload.get('ram_max', 16))}",
                f"duration_min={float(workload.get('duration_min', 10))}",
                f"duration_max={float(workload.get('duration_max', 45))}",
                f"urgent_ratio={float(workload.get('urgent_ratio', 0.4))}",
                f"urgency_threshold={float(workload.get('urgency_threshold', 30))}",
                f"batch_window={int(workload.get('batch_window', 8))}",
                f"w_carbon={float(workload.get('w_carbon', 0.40))}",
                f"w_cost={float(workload.get('w_cost', 0.20))}",
                f"w_load={float(workload.get('w_load', 0.25))}",
                f"w_deadline={float(workload.get('w_deadline', 0.15))}",
            ]
            with open(cfg_path, 'w') as f:
                f.write('\n'.join(cfg_lines) + '\n')

            custom_process = subprocess.Popen([exe_path, "--custom", cfg_path], cwd=PROJECT_ROOT)
            self.send_json_response({"status": "started", "nodes": len(nodes)})
        elif self.path == '/api/custom/stop':
            if _is_running(custom_process):
                custom_process.terminate()
                try:
                    custom_process.wait(timeout=2)
                except Exception:
                    pass
                # Mark latest custom_metrics.json snapshot as stopped so UI locks final summary
                data_file = os.path.join(DIRECTORY, "data", "custom_metrics.json")
                data = self._read_json_file_safe(data_file)
                if data is not None:
                    data["running"] = False
                    try:
                        with open(data_file, 'w') as f:
                            json.dump(data, f)
                    except Exception:
                        pass
                self.send_json_response({"status": "stopped"})
            else:
                self.send_json_response({"status": "not_running"})
        else:
            self.send_error(404)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        super().end_headers()

    def _read_json_file_safe(self, data_file):
        if not os.path.exists(data_file):
            return None
        for _ in range(3):
            try:
                with open(data_file, 'r') as f:
                    return json.load(f)
            except Exception:
                time.sleep(0.02)
        return None

    def do_GET(self):
        global sim_process, custom_process
        if self.path == '/api/status':
            self.send_json_response({"running": _is_running(sim_process)})
        elif self.path == '/api/data':
            # Serve the live metrics JSON generated by C++
            data_file = os.path.join(DIRECTORY, "data", "metrics.json")
            data = self._read_json_file_safe(data_file)
            self.send_json_response(data if data is not None else {}, 200)
        elif self.path == '/api/custom/status':
            self.send_json_response({"running": _is_running(custom_process)})
        elif self.path == '/api/custom/data':
            data_file = os.path.join(DIRECTORY, "data", "custom_metrics.json")
            data = self._read_json_file_safe(data_file)
            if data is not None:
                data["process_running"] = _is_running(custom_process)
                self.send_json_response(data, 200)
            else:
                self.send_json_response({"process_running": _is_running(custom_process)}, 200)
        else:
            super().do_GET()

    def send_json_response(self, data, status=200):
        self.send_response(status)
        self.send_header('Content-type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

if __name__ == "__main__":
    with ReuseAddrTCPServer(("", PORT), SimulationHandler) as httpd:
        print(f"CarbonGrid Server running at http://localhost:{PORT}")
        print("Press Ctrl+C to stop.")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
