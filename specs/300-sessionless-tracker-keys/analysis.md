# Analysis

The key expression runs only for reviewed read and mutation tools. The issue reproduces through the public audit API, but none of its current callers exercises the missing-session branch. The test adapter supplies diagnostics through the existing API without an HTTP injection route or additional production audit instrumentation. Tests assert both the absence of a pooled alert and the positive signal when one caller crosses the threshold.
