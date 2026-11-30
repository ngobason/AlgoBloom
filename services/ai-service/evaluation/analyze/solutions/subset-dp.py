import sys

MOD = 10**9 + 7
data = sys.stdin.read().split()
n, s = int(data[0]), int(data[1])
a = [int(x) for x in data[2:2 + n]]
f = [0] * (s + 1)
f[0] = 1
for x in a:
    for t in range(s, x - 1, -1):
        f[t] = (f[t] + f[t - x]) % MOD
print(f[s])
