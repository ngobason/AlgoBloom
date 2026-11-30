import random
import sys

# S is half the total, so the best windows are long and a scan from each start runs ~N/2 steps.
n, rng = int(sys.argv[1]), random.Random(int(sys.argv[2]))
a = [rng.randint(1, 10**4) for _ in range(n)]
print(n, sum(a) // 2)
print(" ".join(map(str, a)))
