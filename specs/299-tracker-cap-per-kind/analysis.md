# Analysis

The shared map accounts for all 59 evictions at cap 1 in the base reproducer. Per-kind state solves the alternating-call defect, but does not select the right victim within a kind. A separate order of actual alert emissions lets the tracker select a live victim without scanning or relying on the latest touch. An aggregate gauge keeps its existing label-free contract. The original global-cap assertion needs to specify the increased aggregate capacity and corresponding eviction count explicitly.
