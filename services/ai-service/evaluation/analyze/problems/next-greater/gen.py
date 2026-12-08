import random
import sys

# Decreasing values with a random tail: a naive scan from position i runs to the tail, so it is
# quadratic; on uniformly random data the scan would stop after a few steps.
n, rng = int(sys.argv[1]), random.Random(int(sys.argv[2]))
tail = max(1, n // 100)
a = [(n - i) * 1000 + rng.randint(0, 999) for i in range(n - tail)]
a += [rng.randint(1, 10**9) for _ in range(tail)]
print(n)
print(" ".join(map(str, a)))
