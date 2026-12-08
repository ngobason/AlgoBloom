import sys

data = sys.stdin.read().split()
n = int(data[0])
seen = []
for token in data[1:1 + n]:
    x = int(token)
    if x not in seen:
        seen.append(x)
print(len(seen))
