import random
import sys

n, rng = int(sys.argv[1]), random.Random(int(sys.argv[2]))
a = [rng.randint(1, 100) for _ in range(n)]
print(n, rng.randint(1, min(1000, sum(a))))
print(" ".join(map(str, a)))
