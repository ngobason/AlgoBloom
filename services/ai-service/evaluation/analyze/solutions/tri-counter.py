import sys


def main():
    data = sys.stdin.buffer.read().split()
    n = int(data[0])
    a = [int(x) for x in data[1:1 + n]]
    rank = {v: i + 1 for i, v in enumerate(sorted(set(a)))}
    a = [rank[v] for v in a]
    m = len(rank)

    def add(tree, i):
        while i <= m:
            tree[i] += 1
            i += i & -i

    def count(tree, i):
        total = 0
        while i > 0:
            total += tree[i]
            i -= i & -i
        return total

    left = [0] * n
    tree = [0] * (m + 1)
    for i in range(n):
        left[i] = count(tree, a[i] - 1)
        add(tree, a[i])
    tree = [0] * (m + 1)
    answer = 0
    for i in range(n - 1, -1, -1):
        answer += left[i] * ((n - 1 - i) - count(tree, a[i]))
        add(tree, a[i])
    print(answer)


main()
