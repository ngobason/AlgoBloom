#include <bits/stdc++.h>
using namespace std;
struct Counter {
    vector<int> t;
    explicit Counter(int n) : t(n + 1, 0) {}
    void add(int i) { for (; i < (int)t.size(); i += i & -i) ++t[i]; }
    int below(int i) { int s = 0; for (; i > 0; i -= i & -i) s += t[i]; return s; }
};
int main() {
    int n; scanf("%d", &n);
    vector<int> a(n);
    for (auto& x : a) scanf("%d", &x);
    vector<int> v(a);
    sort(v.begin(), v.end());
    v.erase(unique(v.begin(), v.end()), v.end());
    int m = v.size();
    for (auto& x : a) x = lower_bound(v.begin(), v.end(), x) - v.begin() + 1;
    vector<long long> left(n);
    Counter l(m), r(m);
    for (int i = 0; i < n; ++i) { left[i] = l.below(a[i] - 1); l.add(a[i]); }
    long long total = 0;
    for (int i = n - 1; i >= 0; --i) {
        long long right = (n - 1 - i) - r.below(a[i]);
        total += left[i] * right;
        r.add(a[i]);
    }
    printf("%lld\n", total);
}
