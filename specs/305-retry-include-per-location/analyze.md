# Spec analysis for #305

The same global count failed both ways on the plan base. The tests therefore require two independently covered locations to succeed and an uncovered location to fail even when another location includes the policy. A duplicate must fail at the owning location. The #304 scanner already distinguishes real block braces from quoted text and comments. New cases exercise nesting, proxying from a nested `if` and rejecting an include placed outside the direct location body. The #286 tests continue to cover formatting, pool replacement and the control listener.
