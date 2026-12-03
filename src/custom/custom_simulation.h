#pragma once

#include <string>

namespace carbongrid {

/**
 * @brief Runs the custom user-configured Auto-DAA simulation mode.
 * Reads node definitions and workload/algorithm settings from config_path,
 * executes both Greedy+Heap (urgent) and MCMF+Dijkstra (flexible) paths,
 * and exports real-time Work Sight telemetry to JSON.
 */
int run_custom_simulation(const std::string& config_path);

} // namespace carbongrid
