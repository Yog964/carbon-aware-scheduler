#include <iostream>
#include <cassert>
#include <cmath>
#include "models/task.h"
#include "models/node.h"
#include "daa_engine/scoring.h"
#include "cloud_state/cloud_state.h"
#include "carbon_engine/carbon_engine.h"
#include "daa_engine/daa_engine.h"

using namespace carbongrid;

int tests_passed = 0;
int tests_failed = 0;

#define ASSERT_TRUE(condition, message) \
    if (condition) { tests_passed++; } \
    else { tests_failed++; std::cerr << "[FAIL] " << message << std::endl; }

#define ASSERT_EQUAL_FLOAT(a, b, epsilon, message) \
    if (std::abs((a) - (b)) < (epsilon)) { tests_passed++; } \
    else { tests_failed++; std::cerr << "[FAIL] " << message << " (Expected " << (b) << " got " << (a) << ")" << std::endl; }

void test_task_slack() {
    Task t;
    t.execution_duration = 100.0;
    t.deadline = 200.0;
    
    // Slack = 200 - (50 + 100) = 50
    ASSERT_EQUAL_FLOAT(t.slack(50.0), 50.0, 1e-6, "Task slack calculation should be correct");
    
    // Urgent if slack < 30
    ASSERT_TRUE(!t.is_urgent(50.0, 30.0), "Task should not be urgent if slack > threshold");
    
    // Slack = 200 - (80 + 100) = 20
    ASSERT_TRUE(t.is_urgent(80.0, 30.0), "Task should be urgent if slack <= threshold");
}

void test_node_allocation() {
    Node n;
    n.cpu_capacity = 16.0;
    n.ram_capacity = 32.0;
    n.cpu_used = 0.0;
    n.ram_used = 0.0;
    n.is_available = true;
    
    ASSERT_TRUE(n.can_fit(4.0, 8.0), "Empty node should fit small task");
    
    n.allocate(4.0, 8.0, "task1");
    ASSERT_EQUAL_FLOAT(n.cpu_used, 4.0, 1e-6, "CPU used should update");
    ASSERT_EQUAL_FLOAT(n.ram_used, 8.0, 1e-6, "RAM used should update");
    ASSERT_EQUAL_FLOAT(n.cpu_utilization(), 25.0, 1e-6, "CPU util should be 25%");
    
    ASSERT_TRUE(!n.can_fit(16.0, 8.0), "Node should not fit task exceeding capacity");
    
    n.release(4.0, 8.0, "task1");
    ASSERT_EQUAL_FLOAT(n.cpu_used, 0.0, 1e-6, "CPU should be 0 after release");
}

void test_scoring_function() {
    ScoringFunction sf;
    Task t; t.execution_duration = 100; t.deadline = 200; t.priority = 1;
    Node n; n.cpu_capacity = 16.0; n.ram_capacity = 32.0; n.cpu_used = 8.0; n.ram_used = 16.0; // 50% util
    
    double intensity = 425.0; // Mid intensity
    double cost = 0.115;      // Mid cost
    double renewable = 50.0;  // Mid renewable
    double current_time = 0.0;
    
    NodeScore score = sf.compute(t, n, intensity, cost, renewable, current_time);
    
    ASSERT_TRUE(score.total_score >= 0.0 && score.total_score <= 1.0, "Total score should be between 0 and 1");
}

void test_auto_daa_dual_path() {
    CloudState cloud;
    cloud.load_node_profiles("data/nodes/node_profiles.csv");
    cloud.initialize_regions();

    CarbonEngine carbon;
    carbon.load_carbon_data("data/carbon/carbon_intensity.csv");

    DAAEngine daa(cloud, carbon);
    daa.set_urgency_threshold(30.0);
    daa.set_batch_window_size(2);

    Task urgent;
    urgent.task_id = "t_urgent";
    urgent.cpu_required = 2.0;
    urgent.ram_required = 4.0;
    urgent.execution_duration = 20.0;
    urgent.deadline = 30.0; // slack = 10 <= 30

    auto u_decs = daa.schedule_auto(urgent, 0.0);
    ASSERT_TRUE(u_decs.size() == 1 && u_decs[0].success, "Urgent task should schedule immediately");
    ASSERT_TRUE(u_decs[0].algorithm_used == "Greedy+Heap", "Urgent task should choose Greedy+Heap");

    Task flex1;
    flex1.task_id = "t_flex1";
    flex1.cpu_required = 2.0;
    flex1.ram_required = 4.0;
    flex1.execution_duration = 20.0;
    flex1.deadline = 120.0; // slack = 100 > 30

    Task flex2 = flex1;
    flex2.task_id = "t_flex2";

    auto f1_decs = daa.schedule_auto(flex1, 0.0);
    ASSERT_TRUE(f1_decs.empty(), "First flexible task should wait in batch buffer");
    auto f2_decs = daa.schedule_auto(flex2, 0.0);
    ASSERT_TRUE(f2_decs.size() == 2, "Second flexible task should trigger batch MCMF+Dijkstra");
    ASSERT_TRUE(f2_decs[0].success && f2_decs[0].algorithm_used == "MCMF+Dijkstra", "Batch path should choose MCMF+Dijkstra");
}

int main() {
    std::cout << "Running CarbonGrid Unit Tests..." << std::endl;
    
    test_task_slack();
    test_node_allocation();
    test_scoring_function();
    test_auto_daa_dual_path();
    
    std::cout << "Tests Passed: " << tests_passed << std::endl;
    std::cout << "Tests Failed: " << tests_failed << std::endl;
    
    return (tests_failed == 0) ? 0 : 1;
}
