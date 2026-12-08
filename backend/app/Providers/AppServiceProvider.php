<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Events\DiagnosingHealth;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\View;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        \App\Support\EssentialCron::listen();

        // R-54: Charts' own claim and error pages for the sign-in package (the instrument skin). Prepended, so they win over the
        // package's plain views. (resources/views/vendor is git-ignored by the repo's `vendor/` rule, hence a namespace path.)
        View::prependNamespace('dotsso', resource_path('views/sso'));

        // /up answered 200 whenever PHP booted, even with the database down. The framework dispatches DiagnosingHealth
        // before it renders the page: a failing query turns the answer into a 500 (the exception text is never shown).
        Event::listen(DiagnosingHealth::class, fn () => DB::select('select 1'));

        // Global backstop for every /api/* route Laravel's minimal skeleton
        // doesn't throttle by default (bootstrap/app.php enables it via
        // throttleApi()) -- found during an audit that /me, /logout, and
        // the full /strategies and /journal-entries CRUD surfaces had zero
        // rate limiting at all. Keyed by IP only, not by resolved user:
        // this runs as part of the 'api' middleware group, before any
        // route-specific auth:sanctum middleware has resolved a user, so
        // $request->user() is unreliable here regardless of guard --
        // matches Laravel's own historical default limit (60/min). The
        // tighter, purpose-specific limiters below (backtests, auth-login,
        // etc.) still apply on top of this and remain the binding
        // constraint for the routes they cover.
        RateLimiter::for('api', function (Request $request) {
            return Limit::perMinute(60)->by($request->ip());
        });

        // Anonymous callers get a much tighter cap than authenticated users
        // on this endpoint specifically — it triggers a real, live
        // yfinance/ccxt call every time, so it's the platform's main
        // cost/abuse surface.
        RateLimiter::for('backtests', function (Request $request) {
            // $request->user() resolves via the default guard ('web',
            // session-based per config/auth.php) — it never inspects a
            // Bearer token on a route with no auth:sanctum middleware, so
            // it's always null here even for a real authenticated request.
            // Naming the 'sanctum' guard explicitly makes token resolution
            // work regardless of route middleware.
            $user = $request->user('sanctum');

            return $user
                ? Limit::perHour(30)->by('backtests:user:'.$user->id)
                : Limit::perHour(3)->by('backtests:ip:'.$request->ip());
        });

        // Unauthenticated by design (matches the endpoint's current
        // no-auth reality) — still bounded because the OCR shell-out to
        // tesseract is a real local resource cost.
        RateLimiter::for('chart-analysis', function (Request $request) {
            return Limit::perHour(10)->by('chart-analysis:ip:'.$request->ip());
        });

        // Same reasoning as chart-analysis: unauthenticated, but a real
        // live yfinance options-chain call (plus a second OHLCV call for
        // the realized-vol proxy) every time, so it needs its own cost
        // ceiling rather than relying on the global 'api' backstop alone.
        RateLimiter::for('options-vol', function (Request $request) {
            return Limit::perHour(20)->by('options-vol:ip:'.$request->ip());
        });

        // The charting page asks for fresh bars every few seconds while it is open (5 s for crypto, 15 s for the rest), plus a
        // request per instrument or timeframe change. 45 a minute per account covers that with room and stops a script;
        // the price service also reuses each answer for a few seconds, so many viewers cost one upstream call.
        RateLimiter::for('market-candles', function (Request $request) {
            $user = $request->user('sanctum');

            return Limit::perMinute(45)->by($user ? 'market-candles:user:'.$user->id : 'market-candles:ip:'.$request->ip());
        });

        // The header search fires as the person types (the page debounces): 40 a minute per account is generous for a person
        // (the page debounces and asks only from two characters) and a hard stop for a script; the global 'api' limit still applies. Keyed by user, not IP, so a shared office address does not share one budget.
        RateLimiter::for('search', function (Request $request) {
            $user = $request->user('sanctum');

            return Limit::perMinute(40)->by($user ? 'search:user:'.$user->id : 'search:ip:'.$request->ip());
        });

        // Keyed by email+IP, not IP alone: a per-IP-only limit would let one
        // slow attacker rotate the target email and keep guessing forever,
        // while a per-email-only limit would let a botnet lock a victim out
        // of their own account by deliberately tripping it from many IPs.
        // Tight (5/min) because this is the platform's primary credential-
        // stuffing / brute-force surface and a real login has no other cost
        // gate in front of it.
        RateLimiter::for('auth-login', function (Request $request) {
            return Limit::perMinute(5)->by('auth-login:'.strtolower((string) $request->input('email')).':'.$request->ip());
        });

        // Per-IP only: registration has no existing-account identity to key
        // against, so this exists purely to slow down mass fake-account
        // creation from a single source, not to protect any one victim.
        RateLimiter::for('auth-register', function (Request $request) {
            return Limit::perHour(5)->by('auth-register:ip:'.$request->ip());
        });

        \Illuminate\Support\Facades\Event::listen(
            \App\Events\StrategyPerformanceCycleCompleted::class,
            \App\Listeners\LogStrategyPerformanceCycle::class,
        );

        \Illuminate\Support\Facades\Event::listen(
            \App\Events\ComplianceGateRejected::class,
            \App\Listeners\LogComplianceGateRejection::class,
        );
    }
}
