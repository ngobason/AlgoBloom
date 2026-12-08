#include <bits/stdc++.h>
using namespace std;
int main() {
    int n; long long s; scanf("%d %lld", &n, &s);
    vector<long long> a(n);
    for (auto& x : a) scanf("%lld", &x);
    long long sum = 0; int best = 0;
    for (int l = 0, r = 0; r < n; ++r) {
        sum += a[r];
        while (sum > s) sum -= a[l++];
        best = max(best, r - l + 1);
    }
    printf("%d\n", best);
}
