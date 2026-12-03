#include "custom_simulation.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <deque>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <random>
#include <sstream>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "../allocation/resource_allocator.h"
#include "../baseline/baseline_scheduler.h"
#include "../carbon_engine/carbon_engine.h"
#include "../cloud_state/cloud_state.h"
#include "../daa_engine/daa_engine.h"
#include "../daa_engine/scoring.h"
#include "../execution/execution_engine.h"
#include "../metrics/metrics_engine.h"
#include "../models/metrics.h"
#include "../models/node.h"
#include "../models/region.h"
#include "../models/task.h"
#include "../utils/json_writer.h"
#include "../utils/logger.h"
#include "../utils/timer.h"
#include "../workload/workload_generator.h"

#ifdef _WIN32
#include <direct.h>
#include <windows.h>
#undef ERROR
#define MKDIR(dir) _mkdir(dir)
#else
#include <sys/stat.h>
#define MKDIR(dir) mkdir(dir, 0755)
#endif

namespace carbongrid {

namespace {

struct CustomSimConfig {
    std::string nodes_file = "data/nodes/node_profiles.csv";
    std::string carbon_file = "data/carbon/carbon_intensity.csv";
    std::string metrics_file = "dashboard/data/custom_metrics.json";
    int total_tasks = 200;
    double arrival_rate = 40.0;
    int delay_ms = 25;
    double cpu_min = 2.0;
    double cpu_max = 8.0;
    double ram_min = 4.0;
    double ram_max = 16.0;
    double duration_min = 10.0;
    double duration_max = 45.0;
    double urgent_ratio = 0.40;
    double urgency_threshold = 30.0;
    int batch_window = 8;
    double w_carbon = 0.40;
    double w_cost = 0.20;
    double w_load = 0.25;
    double w_deadline = 0.15;
};

struct WorkSightDecision {
    std::string task_id;
    double cpu = 0.0;
    double ram = 0.0;
    double duration = 0.0;
    double slack = 0.0;
    std::string urgency;
    std::string algorithm;
    std::string reason;
    std::string node_id;
    std::string region_id;
    int time_slot = 0;
    double score = 0.0;
    double carbon_cost = 0.0;
    double baseline_carbon = 0.0;
    double monetary_cost = 0.0;
    double sched_time_ms = 0.0;
    bool success = false;
    double timestamp = 0.0;
};

struct CandidatePreview {
    std::string node_id;
    std::string region_id;
    double total_score = 0.0;
    double carbon_score = 0.0;
    double cost_score = 0.0;
    double load_score = 0.0;
    double deadline_score = 0.0;
    bool selected = false;
};

std::string trim_copy(const std::string& s) {
    size_t start = s.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) return "";
    size_t end = s.find_last_not_of(" \t\r\n");
    return s.substr(start, end - start + 1);
}

CustomSimConfig load_custom_config(const std::string& path) {
    CustomSimConfig cfg;
    std::ifstream in(path);
    if (!in.is_open()) {
        throw std::runtime_error("Cannot open custom config: " + path);
    }
    std::string line;
    while (std::getline(in, line)) {
        line = trim_copy(line);
        if (line.empty() || line[0] == '#') continue;
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string key = trim_copy(line.substr(0, eq));
        std::string val = trim_copy(line.substr(eq + 1));
        if (key == "nodes_file") cfg.nodes_file = val;
        else if (key == "carbon_file") cfg.carbon_file = val;
        else if (key == "metrics_file") cfg.metrics_file = val;
        else if (key == "total_tasks") cfg.total_tasks = std::max(1, std::stoi(val));
        else if (key == "arrival_rate") cfg.arrival_rate = std::max(1.0, std::stod(val));
        else if (key == "delay_ms") cfg.delay_ms = std::max(0, std::stoi(val));
        else if (key == "cpu_min") cfg.cpu_min = std::max(0.25, std::stod(val));
        else if (key == "cpu_max") cfg.cpu_max = std::max(cfg.cpu_min, std::stod(val));
        else if (key == "ram_min") cfg.ram_min = std::max(0.5, std::stod(val));
        else if (key == "ram_max") cfg.ram_max = std::max(cfg.ram_min, std::stod(val));
        else if (key == "duration_min") cfg.duration_min = std::max(1.0, std::stod(val));
        else if (key == "duration_max") cfg.duration_max = std::max(cfg.duration_min, std::stod(val));
        else if (key == "urgent_ratio") cfg.urgent_ratio = std::max(0.0, std::min(1.0, std::stod(val)));
        else if (key == "urgency_threshold") cfg.urgency_threshold = std::max(1.0, std::stod(val));
        else if (key == "batch_window") cfg.batch_window = std::max(2, std::stoi(val));
        else if (key == "w_carbon") cfg.w_carbon = std::max(0.0, std::stod(val));
        else if (key == "w_cost") cfg.w_cost = std::max(0.0, std::stod(val));
        else if (key == "w_load") cfg.w_load = std::max(0.0, std::stod(val));
        else if (key == "w_deadline") cfg.w_deadline = std::max(0.0, std::stod(val));
    }
    if (cfg.cpu_max < cfg.cpu_min) cfg.cpu_max = cfg.cpu_min;
    if (cfg.ram_max < cfg.ram_min) cfg.ram_max = cfg.ram_min;
    if (cfg.duration_max < cfg.duration_min) cfg.duration_max = cfg.duration_min;
    return cfg;
}

std::string format_one_decimal(double v) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(1) << v;
    return oss.str();
}

void write_json_atomic(const std::string& filepath, const std::string& content) {
    MKDIR("dashboard");
    MKDIR("dashboard/data");
    std::string tmp_path = filepath + ".tmp";
    std::ofstream out(tmp_path, std::ios::trunc);
    if (!out.is_open()) {
        return;
    }
    out << content;
    out.close();
#ifdef _WIN32
    MoveFileExA(tmp_path.c_str(), filepath.c_str(), MOVEFILE_REPLACE_EXISTING);
#else
    std::rename(tmp_path.c_str(), filepath.c_str());
#endif
}

std::vector<CandidatePreview> build_candidates_from_greedy(
    const std::vector<HeapEntry>& entries,
    const CloudState& cloud_state,
    const std::string& selected_node_id) {
    std::vector<HeapEntry> sorted = entries;
    std::sort(sorted.begin(), sorted.end(), [](const HeapEntry& a, const HeapEntry& b) {
        return a.score < b.score;
    });
    std::vector<CandidatePreview> out;
    size_t limit = std::min<size_t>(6, sorted.size());
    for (size_t i = 0; i < limit; ++i) {
        CandidatePreview cp;
        cp.node_id = sorted[i].node_id;
        cp.region_id = cloud_state.get_node(cp.node_id).region_id;
        cp.total_score = sorted[i].detailed_score.total_score;
        cp.carbon_score = sorted[i].detailed_score.carbon_score;
        cp.cost_score = sorted[i].detailed_score.cost_score;
        cp.load_score = sorted[i].detailed_score.load_score;
        cp.deadline_score = sorted[i].detailed_score.deadline_score;
        cp.selected = (cp.node_id == selected_node_id);
        out.push_back(cp);
    }
    return out;
}

std::vector<CandidatePreview> build_candidates_for_task(
    const Task& task,
    CloudState& cloud_state,
    const CarbonEngine& carbon_engine,
    const ScoringWeights& weights,
    double current_time,
    const std::string& selected_node_id) {
    ScoringFunction sf(weights);
    std::vector<Node*> nodes = cloud_state.get_all_nodes();
    std::vector<CandidatePreview> out;
    for (Node* n : nodes) {
        if (!n->is_available) continue;
        double intensity = carbon_engine.get_carbon_intensity(n->region_id, current_time);
        double cost = carbon_engine.get_electricity_cost(n->region_id, current_time);
        double renewable = carbon_engine.get_renewable_pct(n->region_id, current_time);
        NodeScore ns = sf.compute(task, *n, intensity, cost, renewable, current_time);
        CandidatePreview cp;
        cp.node_id = n->node_id;
        cp.region_id = n->region_id;
        cp.total_score = ns.total_score;
        cp.carbon_score = ns.carbon_score;
        cp.cost_score = ns.cost_score;
        cp.load_score = ns.load_score;
        cp.deadline_score = ns.deadline_score;
        cp.selected = (n->node_id == selected_node_id);
        out.push_back(cp);
    }
    std::sort(out.begin(), out.end(), [](const CandidatePreview& a, const CandidatePreview& b) {
        return a.total_score < b.total_score;
    });
    if (out.size() > 6) out.resize(6);
    return out;
}

void write_custom_snapshot(
    const CustomSimConfig& cfg,
    bool running,
    double now,
    int tasks_generated,
    int greedy_count,
    int mcmf_count,
    double greedy_carbon,
    double mcmf_carbon,
    int retry_pending_count,
    CloudState& cloud_state,
    const CarbonEngine& carbon_engine,
    const DAAEngine& daa_engine,
    const ExecutionEngine& execution_engine,
    const MetricsEngine& metrics,
    const std::unordered_map<std::string, int>& region_task_counts,
    const std::unordered_map<std::string, int>& node_task_counts,
    const std::unordered_map<std::string, double>& node_carbon_totals,
    const std::unordered_map<std::string, double>& node_peak_cpu,
    const std::unordered_map<std::string, double>& node_peak_ram,
    double peak_avg_cpu,
    double active_avg_cpu,
    int peak_running_count,
    const std::deque<WorkSightDecision>& recent_decisions,
    const std::vector<CandidatePreview>& last_candidates) {

    auto clean_zero = [](double v) { return (std::abs(v) < 1e-9) ? 0.0 : v; };

    JsonObject root;
    root.set("type", std::string("custom_metrics"));
    root.set("running", running);
    root.set("timestamp", now);
    root.set("total_target", cfg.total_tasks);
    root.set("generated_count", tasks_generated);
    root.set("pending_count", retry_pending_count + daa_engine.pending_batch_count());
    root.set("retry_queue_count", retry_pending_count);
    root.set("batch_buffer_count", daa_engine.pending_batch_count());
    root.set("batch_window_size", cfg.batch_window);
    root.set("urgency_threshold", cfg.urgency_threshold);
    root.set("running_count", execution_engine.running_count());
    root.set("peak_running_count", peak_running_count);
    root.set("completed_count", metrics.total_completed());
    root.set("failed_count", metrics.total_failed());
    root.set("scheduled_count", metrics.total_scheduled());
    root.set("greedy_count", greedy_count);
    root.set("mcmf_count", mcmf_count);
    root.set("avg_scheduling_time", metrics.avg_scheduling_time_ms());
    root.set("avg_latency", metrics.avg_latency());
    root.set("deadline_violations", metrics.total_deadline_violations());
    root.set("avg_cpu", clean_zero(cloud_state.avg_cpu_utilization()));
    root.set("avg_ram", clean_zero(cloud_state.avg_ram_utilization()));
    root.set("peak_avg_cpu", clean_zero(peak_avg_cpu));
    root.set("active_avg_cpu", clean_zero(active_avg_cpu));
    root.set("throughput", metrics.throughput(now));
    root.set("carbon_reduction", metrics.carbon_reduction_pct());
    root.set("cost_reduction", metrics.cost_reduction_pct());
    root.set("baseline_carbon", metrics.baseline_total_carbon());
    root.set("carbongrid_carbon", metrics.total_carbon());
    root.set("baseline_cost", metrics.baseline_total_cost());
    root.set("carbongrid_cost", metrics.total_cost());
    root.set("greedy_carbon", greedy_carbon);
    root.set("mcmf_carbon", mcmf_carbon);

    // Per-node live array
    std::vector<JsonObject> nodes_json;
    std::vector<Node*> all_nodes = cloud_state.get_all_nodes();
    std::sort(all_nodes.begin(), all_nodes.end(), [](const Node* a, const Node* b) {
        return a->node_id < b->node_id;
    });
    for (const Node* n : all_nodes) {
        JsonObject nj;
        nj.set("node_id", n->node_id);
        nj.set("region_id", n->region_id);
        nj.set("cpu_used", clean_zero(n->cpu_used));
        nj.set("cpu_capacity", n->cpu_capacity);
        nj.set("cpu_pct", clean_zero(n->cpu_utilization()));
        nj.set("ram_used", clean_zero(n->ram_used));
        nj.set("ram_capacity", n->ram_capacity);
        nj.set("ram_pct", clean_zero(n->ram_utilization()));
        nj.set("peak_cpu_pct", clean_zero(node_peak_cpu.count(n->node_id) ? node_peak_cpu.at(n->node_id) : 0.0));
        nj.set("peak_ram_pct", clean_zero(node_peak_ram.count(n->node_id) ? node_peak_ram.at(n->node_id) : 0.0));
        nj.set("tasks_handled", node_task_counts.count(n->node_id) ? node_task_counts.at(n->node_id) : 0);
        nj.set("carbon_emitted", node_carbon_totals.count(n->node_id) ? node_carbon_totals.at(n->node_id) : 0.0);
        nj.set("pue", n->power_usage_effectiveness);
        nj.set("is_available", n->is_available);
        nj.set("running_tasks", static_cast<int>(n->running_tasks.size()));
        nj.set("carbon_intensity", carbon_engine.get_carbon_intensity(n->region_id, now));
        nj.set("renewable_pct", carbon_engine.get_renewable_pct(n->region_id, now));
        nj.set("electricity_cost", carbon_engine.get_electricity_cost(n->region_id, now));
        nodes_json.push_back(nj);
    }
    root.set_array("nodes", nodes_json);

    // Per-region summary array
    std::vector<JsonObject> regions_json;
    for (const Region& r : cloud_state.get_regions()) {
        JsonObject rj;
        rj.set("region_id", r.region_id);
        rj.set("node_count", static_cast<int>(r.node_ids.size()));
        rj.set("carbon_intensity", carbon_engine.get_carbon_intensity(r.region_id, now));
        rj.set("renewable_pct", carbon_engine.get_renewable_pct(r.region_id, now));
        rj.set("electricity_cost", carbon_engine.get_electricity_cost(r.region_id, now));
        int tcount = region_task_counts.count(r.region_id) ? region_task_counts.at(r.region_id) : 0;
        rj.set("task_count", tcount);
        double reg_cpu_sum = 0.0;
        double reg_peak_sum = 0.0;
        for (const std::string& nid : r.node_ids) {
            const Node& rn = cloud_state.get_node(nid);
            reg_cpu_sum += rn.cpu_utilization();
            if (node_peak_cpu.count(nid)) reg_peak_sum += node_peak_cpu.at(nid);
        }
        double denom = r.node_ids.empty() ? 1.0 : static_cast<double>(r.node_ids.size());
        rj.set("avg_cpu_pct", clean_zero(reg_cpu_sum / denom));
        rj.set("peak_cpu_pct", clean_zero(reg_peak_sum / denom));
        regions_json.push_back(rj);
    }
    root.set_array("regions", regions_json);

    // Recent Auto-DAA decisions (Work Sight log)
    std::vector<JsonObject> decs_json;
    for (const auto& d : recent_decisions) {
        JsonObject dj;
        dj.set("task_id", d.task_id);
        dj.set("cpu", d.cpu);
        dj.set("ram", d.ram);
        dj.set("duration", d.duration);
        dj.set("slack", d.slack);
        dj.set("urgency", d.urgency);
        dj.set("algorithm", d.algorithm);
        dj.set("reason", d.reason);
        dj.set("node_id", d.node_id);
        dj.set("region_id", d.region_id);
        dj.set("time_slot", d.time_slot);
        dj.set("score", d.score);
        dj.set("carbon_cost", d.carbon_cost);
        dj.set("baseline_carbon", d.baseline_carbon);
        dj.set("monetary_cost", d.monetary_cost);
        dj.set("sched_time_ms", d.sched_time_ms);
        dj.set("success", d.success);
        dj.set("timestamp", d.timestamp);
        decs_json.push_back(dj);
    }
    root.set_array("recent_decisions", decs_json);

    // Latest candidate comparison
    std::vector<JsonObject> cand_json;
    for (const auto& c : last_candidates) {
        JsonObject cj;
        cj.set("node_id", c.node_id);
        cj.set("region_id", c.region_id);
        cj.set("total_score", c.total_score);
        cj.set("carbon_score", c.carbon_score);
        cj.set("cost_score", c.cost_score);
        cj.set("load_score", c.load_score);
        cj.set("deadline_score", c.deadline_score);
        cj.set("selected", c.selected);
        cand_json.push_back(cj);
    }
    root.set_array("last_candidates", cand_json);

    write_json_atomic(cfg.metrics_file, root.to_string());
}

} // namespace

int run_custom_simulation(const std::string& config_path) {
    Logger::get_instance().set_min_level(LogLevel::INFO);
    Logger::get_instance().log(LogLevel::INFO, "=== CarbonGrid Custom Auto-DAA Mode ===");

    CustomSimConfig cfg = load_custom_config(config_path);

    CloudState cloud_state;
    cloud_state.load_node_profiles(cfg.nodes_file);
    cloud_state.initialize_regions();

    // Independent baseline cluster so round-robin baseline is unaffected by CarbonGrid allocations
    CloudState baseline_cloud;
    baseline_cloud.load_node_profiles(cfg.nodes_file);
    baseline_cloud.initialize_regions();

    CarbonEngine carbon_engine;
    carbon_engine.load_carbon_data(cfg.carbon_file);

    auto any_node_can_ever_fit = [&](const Task& t) -> bool {
        for (Node* n : cloud_state.get_all_nodes()) {
            if (n->is_available && n->cpu_capacity >= t.cpu_required && n->ram_capacity >= t.ram_required) {
                return true;
            }
        }
        return false;
    };

    WorkloadConfig wcfg;
    wcfg.default_tasks_per_sec = cfg.arrival_rate;
    wcfg.cpu_min = cfg.cpu_min;
    wcfg.cpu_max = cfg.cpu_max;
    wcfg.cpu_mean = 0.5 * (cfg.cpu_min + cfg.cpu_max);
    wcfg.cpu_stddev = std::max(0.25, (cfg.cpu_max - cfg.cpu_min) / 4.0);
    wcfg.ram_min = cfg.ram_min;
    wcfg.ram_max = cfg.ram_max;
    wcfg.ram_mean = 0.5 * (cfg.ram_min + cfg.ram_max);
    wcfg.ram_stddev = std::max(0.5, (cfg.ram_max - cfg.ram_min) / 4.0);
    wcfg.duration_min = cfg.duration_min;
    wcfg.duration_max = cfg.duration_max;
    wcfg.duration_mean = 0.5 * (cfg.duration_min + cfg.duration_max);
    wcfg.duration_stddev = std::max(1.0, (cfg.duration_max - cfg.duration_min) / 4.0);
    wcfg.urgent_ratio = cfg.urgent_ratio;

    WorkloadGenerator workload_gen;
    workload_gen.set_config(wcfg);

    ScoringWeights weights;
    weights.carbon_weight = cfg.w_carbon;
    weights.cost_weight = cfg.w_cost;
    weights.load_weight = cfg.w_load;
    weights.deadline_weight = cfg.w_deadline;

    DAAEngine daa_engine(cloud_state, carbon_engine);
    daa_engine.set_urgency_threshold(cfg.urgency_threshold);
    daa_engine.set_batch_window_size(cfg.batch_window);
    daa_engine.set_scoring_weights(weights);

    ResourceAllocator allocator(cloud_state, carbon_engine);
    ExecutionEngine execution_engine(cloud_state, allocator);
    ResourceAllocator baseline_allocator(baseline_cloud, carbon_engine);
    ExecutionEngine baseline_exec(baseline_cloud, baseline_allocator);
    MetricsEngine metrics;
    BaselineScheduler baseline(BaselineStrategy::ROUND_ROBIN);

    SimulationClock sim_clock;
    sim_clock.start();

    std::mt19937 rng(static_cast<unsigned int>(
        std::chrono::steady_clock::now().time_since_epoch().count()));
    std::uniform_real_distribution<double> u01(0.0, 1.0);

    std::vector<Task*> active_running_tasks;
    std::vector<Task*> active_baseline_tasks;
    std::unordered_map<std::string, Task*> task_lookup;
    std::deque<Task*> retry_queue;
    std::deque<WorkSightDecision> recent_decisions;
    std::unordered_map<std::string, int> region_task_counts;
    std::unordered_map<std::string, int> node_task_counts;
    std::unordered_map<std::string, double> node_carbon_totals;
    std::unordered_map<std::string, double> node_peak_cpu;
    std::unordered_map<std::string, double> node_peak_ram;
    std::vector<CandidatePreview> last_candidates;

    int tasks_generated = 0;
    int greedy_count = 0;
    int mcmf_count = 0;
    double greedy_carbon = 0.0;
    double mcmf_carbon = 0.0;
    double peak_avg_cpu = 0.0;
    double active_cpu_sum = 0.0;
    int active_cpu_samples = 0;
    int peak_running_count = 0;
    size_t baseline_rr_fallback = 0;

    std::vector<Node*> sorted_baseline_nodes = baseline_cloud.get_all_nodes();
    std::sort(sorted_baseline_nodes.begin(), sorted_baseline_nodes.end(), [](const Node* a, const Node* b) {
        return a->node_id < b->node_id;
    });

    double next_task_time = 0.0;
    double last_snapshot_wall = 0.0;
    int tick = 0;

    auto push_decision = [&](const WorkSightDecision& d) {
        recent_decisions.push_front(d);
        while (recent_decisions.size() > 30) {
            recent_decisions.pop_back();
        }
    };

    auto dispatch_decision = [&](Task& task, const SchedulingDecision& dec,
                                 const std::string& reason, bool used_greedy_candidates,
                                 double now) -> bool {
        if (!dec.success || dec.node_id.empty()) {
            return false;
        }
        if (task.state != TaskState::QUEUED) {
            execution_engine.submit_task(task);
        }
        if (!execution_engine.schedule_task(task, dec.node_id, now, dec.time_slot)) {
            return false;
        }
        active_running_tasks.push_back(&task);

        metrics.record_scheduling_event();
        metrics.record_task_scheduled(task);
        metrics.record_scheduling_time(dec.scheduling_time_ms);
        metrics.record_carbongrid_carbon(task.carbon_cost);
        metrics.record_carbongrid_cost(task.monetary_cost);

        if (dec.algorithm_used == "Greedy+Heap") {
            greedy_count++;
            greedy_carbon += task.carbon_cost;
        } else {
            mcmf_count++;
            mcmf_carbon += task.carbon_cost;
        }
        region_task_counts[dec.region_id]++;
        node_task_counts[dec.node_id]++;
        node_carbon_totals[dec.node_id] += task.carbon_cost;

        // Independent Baseline comparison on baseline_cloud
        double b_carbon = task.carbon_cost;
        std::string b_node = baseline.select_node(task, baseline_cloud);
        bool baseline_fitted = !b_node.empty();
        if (b_node.empty() && !sorted_baseline_nodes.empty()) {
            for (size_t i = 0; i < sorted_baseline_nodes.size(); ++i) {
                size_t idx = (baseline_rr_fallback + i) % sorted_baseline_nodes.size();
                Node* bn_ptr = sorted_baseline_nodes[idx];
                if (bn_ptr->is_available && bn_ptr->cpu_capacity >= task.cpu_required &&
                    bn_ptr->ram_capacity >= task.ram_required) {
                    b_node = bn_ptr->node_id;
                    baseline_rr_fallback = (idx + 1) % sorted_baseline_nodes.size();
                    break;
                }
            }
        }
        if (!b_node.empty()) {
            const Node& bn = baseline_cloud.get_node(b_node);
            if (baseline_fitted) {
                Task* btask = new Task(task);
                baseline_exec.submit_task(*btask);
                if (baseline_exec.schedule_task(*btask, b_node, now, 0)) {
                    active_baseline_tasks.push_back(btask);
                } else {
                    baseline_exec.fail_task(*btask);
                    delete btask;
                }
            }

            b_carbon = carbon_engine.compute_task_carbon(
                task.cpu_required, task.execution_duration,
                carbon_engine.get_carbon_intensity(bn.region_id, now),
                bn.power_usage_effectiveness);
            double b_cost = carbon_engine.compute_task_cost(
                task.cpu_required, task.execution_duration,
                carbon_engine.get_electricity_cost(bn.region_id, now),
                bn.power_usage_effectiveness);
            metrics.record_baseline_carbon(b_carbon);
            metrics.record_baseline_cost(b_cost);
        }

        WorkSightDecision wd;
        wd.task_id = task.task_id;
        wd.cpu = task.cpu_required;
        wd.ram = task.ram_required;
        wd.duration = task.execution_duration;
        wd.slack = task.slack(now);
        wd.urgency = (wd.slack <= cfg.urgency_threshold) ? "URGENT" : "FLEXIBLE";
        wd.algorithm = dec.algorithm_used;
        wd.reason = reason;
        wd.node_id = dec.node_id;
        wd.region_id = dec.region_id;
        wd.time_slot = dec.time_slot;
        wd.score = dec.score;
        wd.carbon_cost = task.carbon_cost;
        wd.baseline_carbon = b_carbon;
        wd.monetary_cost = task.monetary_cost;
        wd.sched_time_ms = dec.scheduling_time_ms;
        wd.success = true;
        wd.timestamp = now;
        push_decision(wd);

        if (used_greedy_candidates && !daa_engine.last_greedy_candidates().empty()) {
            last_candidates = build_candidates_from_greedy(
                daa_engine.last_greedy_candidates(), cloud_state, dec.node_id);
        } else {
            last_candidates = build_candidates_for_task(
                task, cloud_state, carbon_engine, weights, now, dec.node_id);
        }
        return true;
    };

    auto process_decisions = [&](const std::vector<SchedulingDecision>& decs, double now) {
        for (const auto& dec : decs) {
            if (!task_lookup.count(dec.task_id)) continue;
            Task* t = task_lookup[dec.task_id];
            if (t->state == TaskState::RUNNING || t->state == TaskState::COMPLETED || t->state == TaskState::FAILED) {
                continue;
            }
            double slack_val = t->slack(now);
            std::string reason;
            bool is_greedy = (dec.algorithm_used == "Greedy+Heap");
            if (is_greedy) {
                reason = "Urgent slack " + format_one_decimal(slack_val) + "s <= " +
                         format_one_decimal(cfg.urgency_threshold) + "s -> Fast Path Greedy+Heap";
            } else {
                reason = "Flexible slack " + format_one_decimal(slack_val) + "s > " +
                         format_one_decimal(cfg.urgency_threshold) + "s -> Batch Carbon MCMF+Dijkstra";
            }

            if (dispatch_decision(*t, dec, reason, is_greedy, now)) {
                continue;
            }

            // Adaptive fallback: if MCMF batch node filled concurrently, try Greedy on remaining free nodes
            SchedulingDecision fallback = daa_engine.schedule_urgent(*t, now);
            if (fallback.success) {
                std::string fb_reason = "Node busy during batch -> Adaptive Greedy+Heap fallback";
                if (dispatch_decision(*t, fallback, fb_reason, true, now)) {
                    continue;
                }
            }

            // Re-queue if cluster is temporarily saturated
            if (!any_node_can_ever_fit(*t)) {
                execution_engine.fail_task(*t);
                metrics.record_task_failed(*t);
                WorkSightDecision fd;
                fd.task_id = t->task_id;
                fd.cpu = t->cpu_required;
                fd.ram = t->ram_required;
                fd.duration = t->execution_duration;
                fd.slack = slack_val;
                fd.urgency = (slack_val <= cfg.urgency_threshold) ? "URGENT" : "FLEXIBLE";
                fd.algorithm = "Rejected";
                fd.reason = "Task exceeds max available node CPU/RAM capacity";
                fd.success = false;
                fd.timestamp = now;
                push_decision(fd);
                task_lookup.erase(t->task_id);
                delete t;
            } else {
                retry_queue.push_back(t);
            }
        }
    };

    auto sync_completions = [&]() {
        size_t i = 0;
        while (i < active_running_tasks.size()) {
            Task* t = active_running_tasks[i];
            if (t->state == TaskState::COMPLETED) {
                metrics.record_task_finished(*t);
                task_lookup.erase(t->task_id);
                delete t;
                active_running_tasks[i] = active_running_tasks.back();
                active_running_tasks.pop_back();
            } else if (t->state == TaskState::FAILED) {
                task_lookup.erase(t->task_id);
                delete t;
                active_running_tasks[i] = active_running_tasks.back();
                active_running_tasks.pop_back();
            } else {
                ++i;
            }
        }
        size_t bi = 0;
        while (bi < active_baseline_tasks.size()) {
            Task* bt = active_baseline_tasks[bi];
            if (bt->state == TaskState::COMPLETED || bt->state == TaskState::FAILED) {
                delete bt;
                active_baseline_tasks[bi] = active_baseline_tasks.back();
                active_baseline_tasks.pop_back();
            } else {
                ++bi;
            }
        }
    };

    try {
        while (tasks_generated < cfg.total_tasks ||
               daa_engine.pending_batch_count() > 0 ||
               !retry_queue.empty() ||
               execution_engine.running_count() > 0) {
#ifdef _WIN32
            if (cfg.delay_ms > 0) {
                Sleep(cfg.delay_ms);
            }
#endif
            double now = sim_clock.now();

            // 1. Complete finished running tasks and free node resources
            execution_engine.update(now);
            baseline_exec.update(now);
            sync_completions();

            // 2. Retry queued tasks that previously waited for node capacity
            size_t retry_n = retry_queue.size();
            for (size_t i = 0; i < retry_n; ++i) {
                Task* qt = retry_queue.front();
                retry_queue.pop_front();
                if (now > qt->deadline) {
                    execution_engine.fail_task(*qt);
                    metrics.record_task_failed(*qt);
                    WorkSightDecision fd;
                    fd.task_id = qt->task_id;
                    fd.cpu = qt->cpu_required;
                    fd.ram = qt->ram_required;
                    fd.duration = qt->execution_duration;
                    fd.slack = qt->slack(now);
                    fd.urgency = "EXPIRED";
                    fd.algorithm = "Dropped";
                    fd.reason = "Deadline missed while waiting in cluster queue";
                    fd.success = false;
                    fd.timestamp = now;
                    push_decision(fd);
                    task_lookup.erase(qt->task_id);
                    delete qt;
                    continue;
                }
                SchedulingDecision dec = daa_engine.schedule_urgent(*qt, now);
                if (!dec.success || !dispatch_decision(*qt, dec,
                        "Cluster freed capacity -> Dispatched from wait queue via Greedy+Heap", true, now)) {
                    retry_queue.push_back(qt);
                }
            }

            // 3. Generate newly arriving tasks up to 6 per tick for crisp pacing
            int spawned_this_tick = 0;
            while (tasks_generated < cfg.total_tasks && now >= next_task_time && spawned_this_tick < 6) {
                Task* task = new Task(workload_gen.generate_task(now));
                // Shape deadline explicitly around urgency_threshold so urgent_ratio splits cleanly
                bool make_urgent = (u01(rng) < cfg.urgent_ratio);
                double slack = make_urgent
                    ? cfg.urgency_threshold * (0.20 + 0.65 * u01(rng))
                    : cfg.urgency_threshold * (1.40 + 2.60 * u01(rng));
                task->deadline = task->arrival_time + task->execution_duration + slack;

                task_lookup[task->task_id] = task;
                tasks_generated++;
                spawned_this_tick++;

                execution_engine.submit_task(*task);

                if (!any_node_can_ever_fit(*task)) {
                    execution_engine.fail_task(*task);
                    metrics.record_task_failed(*task);
                    WorkSightDecision fd;
                    fd.task_id = task->task_id;
                    fd.cpu = task->cpu_required;
                    fd.ram = task->ram_required;
                    fd.duration = task->execution_duration;
                    fd.slack = task->slack(now);
                    fd.urgency = make_urgent ? "URGENT" : "FLEXIBLE";
                    fd.algorithm = "Rejected";
                    fd.reason = "Requires more CPU/RAM than largest selected node";
                    fd.success = false;
                    fd.timestamp = now;
                    push_decision(fd);
                    task_lookup.erase(task->task_id);
                    delete task;
                } else {
                    std::vector<SchedulingDecision> decs = daa_engine.schedule_auto(*task, now);
                    if (!decs.empty()) {
                        process_decisions(decs, now);
                    }
                }

                next_task_time = now + workload_gen.next_inter_arrival_time();
            }

            // 4. Once all tasks have arrived, flush any remaining flexible batch to MCMF+Dijkstra
            if (tasks_generated >= cfg.total_tasks && daa_engine.pending_batch_count() > 0) {
                std::vector<SchedulingDecision> flushed = daa_engine.flush_batch(now);
                process_decisions(flushed, now);
            }

            // Track peak & active utilization across cluster & nodes
            for (const Node* n : cloud_state.get_all_nodes()) {
                node_peak_cpu[n->node_id] = std::max(node_peak_cpu[n->node_id], n->cpu_utilization());
                node_peak_ram[n->node_id] = std::max(node_peak_ram[n->node_id], n->ram_utilization());
            }
            if (execution_engine.running_count() > 0) {
                double cur_avg = cloud_state.avg_cpu_utilization();
                peak_avg_cpu = std::max(peak_avg_cpu, cur_avg);
                active_cpu_sum += cur_avg;
                active_cpu_samples++;
                peak_running_count = std::max(peak_running_count, execution_engine.running_count());
            }

            // 5. Write live snapshot every 2 ticks
            if (tick % 2 == 0) {
                double active_avg_cpu = (active_cpu_samples > 0) ? (active_cpu_sum / active_cpu_samples) : 0.0;
                write_custom_snapshot(
                    cfg, true, now, tasks_generated,
                    greedy_count, mcmf_count, greedy_carbon, mcmf_carbon,
                    static_cast<int>(retry_queue.size()),
                    cloud_state, carbon_engine, daa_engine, execution_engine,
                    metrics, region_task_counts, node_task_counts, node_carbon_totals,
                    node_peak_cpu, node_peak_ram, peak_avg_cpu, active_avg_cpu, peak_running_count,
                    recent_decisions, last_candidates);
            }

            // Advance simulation time faster during post-arrival drain so UI finishes smoothly
            double step = (tasks_generated < cfg.total_tasks) ? 0.1 : 0.5;
            sim_clock.advance(step);
            tick++;
            (void)last_snapshot_wall;
        }
    } catch (const std::exception& e) {
        Logger::get_instance().log(LogLevel::ERROR, std::string("Custom simulation error: ") + e.what());
    }

    // Final snapshot with running = false
    double final_active_avg = (active_cpu_samples > 0) ? (active_cpu_sum / active_cpu_samples) : 0.0;
    write_custom_snapshot(
        cfg, false, sim_clock.now(), tasks_generated,
        greedy_count, mcmf_count, greedy_carbon, mcmf_carbon,
        static_cast<int>(retry_queue.size()),
        cloud_state, carbon_engine, daa_engine, execution_engine,
        metrics, region_task_counts, node_task_counts, node_carbon_totals,
        node_peak_cpu, node_peak_ram, peak_avg_cpu, final_active_avg, peak_running_count,
        recent_decisions, last_candidates);

    for (auto& kv : task_lookup) {
        delete kv.second;
    }
    for (Task* bt : active_baseline_tasks) {
        delete bt;
    }

    Logger::get_instance().log(LogLevel::INFO, "Custom simulation complete.");
    return 0;
}

} // namespace carbongrid
