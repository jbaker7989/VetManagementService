# Convergence for #305

**Base** `r29/plan` (`1713a47`), **red commit** `18bb1a6`.

On the plan base, adding a second proxying location with no retry include exited 0. Putting the include in both locations exited 1 with a global count of two. The renderer now assigns each literal pool `proxy_pass` to its nearest location and requires one managed retry include directly in that location. It names the location and opening line for missing, duplicate and misplaced includes.

| AC | Unit result | Integration result | End-to-end result |
| --- | --- | --- | --- |
| AC1 | One include in each location passes. Missing, inherited or misplaced includes fail. A different upstream does not qualify. | Nesting, CRLF, quoted braces, a conditional proxy and a proxy with a URI suffix produce the expected outcomes. | `nginx -T` shows the policy in both proxying locations and in the control listener. The proxy refuses an uncovered second location. |
| AC2 | A pair of proxying locations with one and two includes identifies the second location and its count. | Two includes on a single line in the second location are counted separately. | The duplicate in the second location stops the Compose proxy with a location-specific diagnostic. |

[Red](evidence/red.log) had 41 passes and 15 failures. [Green](evidence/green.log) had 56 passes. All three awk implementations passed 18 integration tests each, and the audit and diff checks passed. See [commands and counts](evidence/gates.log). The shipped base renders byte for byte as on the plan base. No behaviour-digest input changed.

Low severity, outside the static check: variable upstream authorities and additional nginx include files are beyond the two mounted inputs checked by this renderer. The shipped control listener is verified separately in the Compose test.
