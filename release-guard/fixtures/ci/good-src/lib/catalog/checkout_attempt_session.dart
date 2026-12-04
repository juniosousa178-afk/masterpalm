// CI slim source fixture — safe attemptId bound
const int _kAttemptRandExclusive = 0x7fffffff;

int nextSafeBound() => _kAttemptRandExclusive;
