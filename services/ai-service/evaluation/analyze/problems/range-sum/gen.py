import random
import sys

n, rng = int(sys.argv[1]), random.Random(int(sys.argv[2]))
print(n)
print(" ".join(str(rng.randint(1, 10**9)) for _ in range(n)))
print(n)  # Q = N
lines = []
for _ in range(n):
    left, right = sorted((rng.randint(1, n), rng.randint(1, n)))
    lines.append(f"{left} {right}")
print("\n".join(lines))
