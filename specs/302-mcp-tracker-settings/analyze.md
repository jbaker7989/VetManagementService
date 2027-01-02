# #302 Spec consistency review

| Criterion | Design and test coverage |
| --- | --- |
| AC1 | T2–T3 cover parity with the shared parser, runtime use of the resulting values, and a reviewed stdio startup refusal. |
| AC2 | T2–T3 cover the timer's one-batch bound and cancellation and observe the actual MCP tracker drain through the test preload. |

`sweepTracker()` already provides the required bounded sweep. The MCP changes can integrate after #299 and #300 through the existing public methods. The stdio test uses synthetic session IDs and asserts the actual configured cap, window boundary and idle drain rather than changing the production session model.
