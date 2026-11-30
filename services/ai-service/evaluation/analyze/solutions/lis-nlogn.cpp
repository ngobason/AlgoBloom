#include <bits/stdc++.h>
using namespace std;
int main() {
    ios::sync_with_stdio(false); cin.tie(nullptr);
    int n; cin >> n;
    vector<int> best;  // best[k] = smallest last value of an increasing run of length k+1
    for (int i = 0; i < n; ++i) {
        int x; cin >> x;
        int lo = 0, hi = best.size();
        while (lo < hi) {
            int mid = (lo + hi) / 2;
            if (best[mid] < x) lo = mid + 1; else hi = mid;
        }
        if (lo == (int)best.size()) best.push_back(x); else best[lo] = x;
    }
    cout << best.size() << "\n";
}
