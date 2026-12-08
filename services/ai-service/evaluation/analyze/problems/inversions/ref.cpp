#include <bits/stdc++.h>
using namespace std;
long long sortCount(vector<int>& a, vector<int>& tmp, int lo, int hi) {
    if (hi - lo < 2) return 0;
    int mid = (lo + hi) / 2;
    long long c = sortCount(a, tmp, lo, mid) + sortCount(a, tmp, mid, hi);
    int i = lo, j = mid, k = lo;
    while (i < mid || j < hi) {
        if (j == hi || (i < mid && a[i] <= a[j])) tmp[k++] = a[i++];
        else { c += mid - i; tmp[k++] = a[j++]; }
    }
    copy(tmp.begin() + lo, tmp.begin() + hi, a.begin() + lo);
    return c;
}
int main() {
    int n; scanf("%d", &n);
    vector<int> a(n), tmp(n);
    for (auto& x : a) scanf("%d", &x);
    printf("%lld\n", sortCount(a, tmp, 0, n));
}
