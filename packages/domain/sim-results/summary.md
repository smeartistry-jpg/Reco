# Simulation results (5 seeds)

## baseline: 60 technicians (15% new), 10 jobs a day, 60 days

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 68.0% ±3.0 | 90.8% ±2.3 | 0.138 ±0.024 | ₦3,565 |  |
| engine_v0.2 | 62.0% ±4.3 | 87.7% ±1.9 | 0.29 ±0.065 | ₦3,328 |  |
| engine_without_new_weights | 61.5% ±4.3 | 87.4% ±2.4 | 0.314 ±0.066 | ₦3,305 |  |
| engine_without_recency | 68.3% ±3.7 | 90.1% ±1.2 | 0.142 ±0.027 | ₦3,566 |  |
| engine_without_history_cap | 69.0% ±3.5 | 91.2% ±1.6 | 0.134 ±0.022 | ₦3,561 |  |
| engine_without_exploration | 68.3% ±5.1 | 89.9% ±1.9 | 0.154 ±0.032 | ₦3,555 |  |
| random | 57.7% ±1.9 | 87.9% ±0.8 | 0.365 ±0.034 | ₦3,476 |  |
| cheapest | 44.5% ±2.7 | 82.6% ±1.4 | 0.516 ±0.037 | ₦3,089 |  |
| nearest | 57.2% ±1.7 | 87.1% ±2.0 | 0.352 ±0.053 | ₦3,469 |  |
| highest_rating | 66.4% ±7.5 | 89.9% ±3.1 | 0.268 ±0.102 | ₦3,595 |  |

## cold_start: launch day: every technician is new

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 65.1% ±2.6 | 88.7% ±1.8 | 0.258 ±0.043 | ₦3,419 |  |
| engine_v0.2 | 51.0% ±2.9 | 85.2% ±1.0 | 0.43 ±0.045 | ₦3,123 |  |
| engine_without_new_weights | 52.2% ±4.2 | 86.5% ±1.8 | 0.405 ±0.048 | ₦3,136 |  |
| engine_without_recency | 65.4% ±3.9 | 88.2% ±2.1 | 0.254 ±0.035 | ₦3,441 |  |
| engine_without_history_cap | 65.1% ±2.6 | 88.7% ±1.8 | 0.258 ±0.043 | ₦3,419 |  |
| engine_without_exploration | 65.3% ±1.8 | 88.7% ±1.3 | 0.292 ±0.050 | ₦3,407 |  |
| random | 58.8% ±2.7 | 87.9% ±2.1 | 0.361 ±0.021 | ₦3,457 |  |
| cheapest | 44.6% ±4.2 | 83.4% ±2.3 | 0.505 ±0.037 | ₦3,037 |  |
| nearest | 56.8% ±5.5 | 86.1% ±1.4 | 0.353 ±0.015 | ₦3,455 |  |
| highest_rating | 63.0% ±6.2 | 88.5% ±2.2 | 0.336 ±0.069 | ₦3,519 |  |

## shortage: 20 technicians for 12 jobs a day

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 31.7% ±4.4 | 49.1% ±5.4 | 0.021 ±0.011 | ₦3,466 |  |
| engine_v0.2 | 32.0% ±4.1 | 49.4% ±5.3 | 0.049 ±0.007 | ₦3,423 |  |
| engine_without_new_weights | 30.5% ±4.6 | 49.3% ±5.4 | 0.051 ±0.011 | ₦3,438 |  |
| engine_without_recency | 31.1% ±4.2 | 49.1% ±5.6 | 0.021 ±0.012 | ₦3,466 |  |
| engine_without_history_cap | 31.7% ±5.0 | 49.5% ±5.8 | 0.021 ±0.008 | ₦3,479 |  |
| engine_without_exploration | 31.6% ±4.9 | 48.9% ±5.7 | 0.022 ±0.011 | ₦3,469 |  |
| random | 30.8% ±5.2 | 49.5% ±5.7 | 0.086 ±0.029 | ₦3,479 |  |
| cheapest | 30.8% ±5.3 | 49.3% ±5.5 | 0.121 ±0.054 | ₦3,428 |  |
| nearest | 31.5% ±5.8 | 49.4% ±5.9 | 0.079 ±0.021 | ₦3,468 |  |
| highest_rating | 31.4% ±5.2 | 49.1% ±6.5 | 0.032 ±0.016 | ₦3,505 |  |

## drift: 4 of the best veterans collapse in quality on day 20

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 61.5% ±3.0 | 86.9% ±1.8 | 0.184 ±0.021 | ₦3,558 | degraded 8.5% / 12% |
| engine_v0.2 | 56.7% ±4.5 | 85.0% ±1.8 | 0.306 ±0.041 | ₦3,323 | degraded 5.6% / 8% |
| engine_without_new_weights | 56.0% ±2.9 | 85.1% ±1.5 | 0.326 ±0.041 | ₦3,297 | degraded 5.0% / 6% |
| engine_without_recency | 61.8% ±4.0 | 87.0% ±1.5 | 0.183 ±0.024 | ₦3,564 | degraded 9.1% / 10% |
| engine_without_history_cap | 61.5% ±4.0 | 86.8% ±1.9 | 0.175 ±0.024 | ₦3,563 | degraded 8.6% / 10% |
| engine_without_exploration | 61.9% ±3.2 | 86.8% ±1.2 | 0.204 ±0.043 | ₦3,562 | degraded 8.5% / 11% |
| random | 54.2% ±2.8 | 84.8% ±0.9 | 0.366 ±0.021 | ₦3,487 | degraded 4.2% / 10% |
| cheapest | 44.1% ±3.0 | 82.5% ±1.3 | 0.495 ±0.039 | ₦3,089 | degraded 0.4% / 0% |
| nearest | 53.5% ±3.1 | 84.6% ±2.1 | 0.357 ±0.043 | ₦3,473 | degraded 5.1% / 5% |
| highest_rating | 59.9% ±5.9 | 86.6% ±1.2 | 0.324 ±0.102 | ₦3,606 | degraded 9.0% / 11% |

## inflated_ratings: 6 weak technicians start with fake perfect histories

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 67.9% ±2.9 | 90.0% ±1.8 | 0.148 ±0.035 | ₦3,553 | inflated 1.5% / 20% |
| engine_v0.2 | 58.1% ±2.6 | 86.6% ±1.3 | 0.381 ±0.059 | ₦3,274 | inflated 24.2% / 30% |
| engine_without_new_weights | 60.5% ±4.1 | 87.5% ±1.5 | 0.322 ±0.056 | ₦3,310 | inflated 7.9% / 29% |
| engine_without_recency | 67.7% ±4.5 | 89.8% ±0.7 | 0.146 ±0.018 | ₦3,560 | inflated 1.2% / 32% |
| engine_without_history_cap | 62.6% ±2.3 | 87.5% ±0.5 | 0.249 ±0.040 | ₦3,469 | inflated 24.3% / 31% |
| engine_without_exploration | 68.1% ±4.8 | 89.5% ±2.2 | 0.17 ±0.049 | ₦3,543 | inflated 3.5% / 29% |
| random | 57.4% ±1.5 | 87.2% ±1.3 | 0.374 ±0.037 | ₦3,477 | inflated 10.9% / 28% |
| cheapest | 44.5% ±2.7 | 82.6% ±1.4 | 0.516 ±0.037 | ₦3,089 | inflated 21.6% / 30% |
| nearest | 57.2% ±1.7 | 87.1% ±2.0 | 0.352 ±0.053 | ₦3,469 | inflated 12.4% / 33% |
| highest_rating | 60.9% ±4.9 | 86.7% ±2.4 | 0.348 ±0.061 | ₦3,521 | inflated 23.9% / 32% |

## undercut: 8 weak technicians quote 25% below market

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 67.8% ±3.6 | 90.6% ±1.4 | 0.136 ±0.022 | ₦3,549 | undercut 1.5% / 39% |
| engine_v0.2 | 58.7% ±4.2 | 86.5% ±1.4 | 0.341 ±0.061 | ₦3,201 | undercut 20.8% / 33% |
| engine_without_new_weights | 57.5% ±2.0 | 86.9% ±1.3 | 0.34 ±0.063 | ₦3,174 | undercut 21.7% / 35% |
| engine_without_recency | 67.8% ±4.2 | 90.1% ±0.7 | 0.139 ±0.023 | ₦3,553 | undercut 1.3% / 24% |
| engine_without_history_cap | 69.3% ±4.1 | 90.7% ±1.8 | 0.133 ±0.020 | ₦3,554 | undercut 1.6% / 33% |
| engine_without_exploration | 67.8% ±5.0 | 89.5% ±2.0 | 0.146 ±0.025 | ₦3,549 | undercut 1.4% / 46% |
| random | 56.9% ±3.6 | 85.4% ±1.7 | 0.371 ±0.028 | ₦3,402 | undercut 16.0% / 33% |
| cheapest | 43.8% ±2.5 | 81.1% ±2.5 | 0.534 ±0.045 | ₦2,948 | undercut 33.3% / 33% |
| nearest | 57.2% ±1.7 | 87.1% ±2.0 | 0.352 ±0.053 | ₦3,384 | undercut 16.1% / 33% |
| highest_rating | 66.4% ±7.5 | 89.9% ±3.1 | 0.268 ±0.102 | ₦3,583 | undercut 2.3% / 33% |

## bad_prior: priors far too optimistic (95% accept, 99% on time, strength 50)

| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |
|---|---|---|---|---|---|
| engine | 69.1% ±3.9 | 90.4% ±1.7 | 0.149 ±0.028 | ₦3,521 |  |
| engine_v0.2 | 57.4% ±3.6 | 86.9% ±1.2 | 0.376 ±0.059 | ₦3,240 |  |
| engine_without_new_weights | 56.1% ±2.5 | 86.4% ±2.4 | 0.387 ±0.052 | ₦3,229 |  |
| engine_without_recency | 68.8% ±3.0 | 90.7% ±2.1 | 0.156 ±0.036 | ₦3,515 |  |
| engine_without_history_cap | 66.8% ±2.7 | 90.0% ±1.9 | 0.158 ±0.040 | ₦3,533 |  |
| engine_without_exploration | 66.2% ±4.8 | 89.6% ±2.0 | 0.148 ±0.013 | ₦3,513 |  |
| random | 57.8% ±3.6 | 86.4% ±1.9 | 0.369 ±0.038 | ₦3,474 |  |
| cheapest | 44.5% ±2.7 | 82.6% ±1.4 | 0.516 ±0.037 | ₦3,089 |  |
| nearest | 57.2% ±1.7 | 87.1% ±2.0 | 0.352 ±0.053 | ₦3,469 |  |
| highest_rating | 66.4% ±7.5 | 89.9% ±3.1 | 0.268 ±0.102 | ₦3,595 |  |

## Auto-assign rules

| scenario | rule | auto rate | auto failures | good outcome |
|---|---|---|---|---|
| baseline | lead0_conf0.5 | 43.1% ±9.3 | 18.6% ±1.7 | 68.0% ±3.0 |
| baseline | lead0_conf0.6 | 10.4% ±5.3 | 16.4% ±4.6 | 68.0% ±3.0 |
| baseline | lead2_conf0.5 | 20.1% ±7.2 | 16.4% ±4.5 | 68.0% ±3.0 |
| baseline | lead2_conf0.6 | 10.4% ±5.3 | 16.4% ±4.6 | 68.0% ±3.0 |
| baseline | lead5_conf0.5 | 5.5% ±3.6 | 19.3% ±13.6 | 68.0% ±3.0 |
| baseline | lead5_conf0.6 | 5.3% ±3.5 | 18.3% ±13.5 | 68.0% ±3.0 |
| cold_start | lead0_conf0.5 | 3.9% ±1.5 | 14.3% ±10.2 | 65.1% ±2.6 |
| cold_start | lead0_conf0.6 | 0.2% ±0.4 | 0.0% ±0.0 | 65.1% ±2.6 |
| cold_start | lead2_conf0.5 | 3.9% ±1.5 | 14.3% ±10.2 | 65.1% ±2.6 |
| cold_start | lead2_conf0.6 | 0.2% ±0.4 | 0.0% ±0.0 | 65.1% ±2.6 |
| cold_start | lead5_conf0.5 | 1.3% ±0.9 | 21.6% ±20.5 | 65.1% ±2.6 |
| cold_start | lead5_conf0.6 | 0.2% ±0.4 | 0.0% ±0.0 | 65.1% ±2.6 |
| drift | lead0_conf0.5 | 42.5% ±7.7 | 28.1% ±4.4 | 61.5% ±3.0 |
| drift | lead0_conf0.6 | 8.4% ±4.8 | 29.4% ±10.3 | 61.5% ±3.0 |
| drift | lead2_conf0.5 | 17.4% ±6.8 | 26.9% ±4.7 | 61.5% ±3.0 |
| drift | lead2_conf0.6 | 8.4% ±4.8 | 29.4% ±10.3 | 61.5% ±3.0 |
| drift | lead5_conf0.5 | 4.1% ±3.3 | 28.7% ±11.6 | 61.5% ±3.0 |
| drift | lead5_conf0.6 | 4.0% ±3.2 | 28.9% ±11.5 | 61.5% ±3.0 |
