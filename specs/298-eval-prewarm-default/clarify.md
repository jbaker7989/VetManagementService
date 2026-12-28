# Clarify for #298

1. **Did the claim reproduce?** Yes (`evidence/reproduction.log`). Measured with `evidence/measure-memory.mjs` (`ps` RSS every 50 ms of the replay CLI and its direct workers), full 36-case replay, Node 24.20, macOS, 10 CPUs, 16 GiB:

   | Depth | Worker median / max | One replay peak | Two concurrent (case 29) | Two, ~4 CPUs free |
   | ---: | --- | ---: | ---: | ---: |
   | 0 | 184 / 199 MB | 371 MB | 717 MB | 768 MB |
   | 2 | 186 / 210 MB | 715 MB | 1,231 MB | 1,246 MB |
   | 4 | 190 / 210 MB | 1,021 MB | 1,871 MB | 1,865 MB |
   | 8 | 177 / 197 MB | 1,596 MB | 2,710 MB | 2,797 MB |

   The CLI itself is 167–200 MB. Peak per replay ≈ 200 MB + (depth + 1) × 185 MB. Proven defects: the default is a constant for every host, the guide states no memory figure, and a run can't show which depth it used.
2. **"On 4 CPUs".** macOS has no CPU quota without Docker, and the brief allows Docker only when a test needs it. I approximated it with 6 busy loops on the 10 CPUs. Contention didn't change memory. The validator can confirm on Linux with `docker run --cpus=4 --memory=16g ... node specs/298-eval-prewarm-default/evidence/measure-memory.mjs 4 2`, run from the repository root.
3. **The rule.** It is `min(4, max(1, cpus - 1))`, as the plan recommends. One CPU runs the case and the rest load spares. More than 4 spares didn't shorten a replay (7 s at depth 4, 8 s at 8). The memory cap is `floor((memory / 4 / 2 - 200 MB) / 200 MB) - 1`. A quarter of memory is shared by case 29's two replays, and the running case's own worker is taken off. The cap can go to 0 on hosts under about 4.8 GiB, where even one spare per replay would take more than a quarter of memory. 200 MB per worker is the measured median rounded up, and covers most of the 220 MB maximum.
4. **Justification for a 4-vCPU, 16 GB runner (GitHub `ubuntu-latest`).** The CPU rule gives 3 and the memory cap gives 7–8, so the default is 3. A replay peaks near 0.95 GB and case 29 near 1.9 GB, about 12% of memory. Three spares can load while one CPU runs the case.
5. **Containers.** `os.totalmem()` ignores cgroup limits, so `process.constrainedMemory()` is used when it is positive and lower. `availableParallelism()` follows the affinity mask. Whether it follows a cgroup CPU quota depends on the libuv version, so the guide says to set `VET_EVAL_PREWARM` explicitly when the quota is lower than the visible CPUs.
6. **E2E host stub.** The CLI test preloads a module (`node --import`) that replaces `os.availableParallelism`, `os.totalmem` and `process.constrainedMemory`. The real CLI then runs the rule for a 4-vCPU, 16 GB host, a 2-CPU host and a 4 GiB host on any machine.
7. **The existing 251 unit test** asserted `prewarmDepth({ env: {} }) === 4`, which is host-dependent now. It now passes a stubbed 10-CPU, 16 GiB host, where the rule gives 4. Its override and refusal assertions are unchanged, and nothing was weakened.
