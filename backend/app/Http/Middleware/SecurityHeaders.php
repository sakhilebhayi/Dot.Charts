<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Baseline browser protections on every Laravel response (fleet baseline, R-22 Priority 5.2; same shape as InfoDot's
 * middleware). A header the route already set is left alone.
 *
 * ENFORCED now: nosniff, X-Frame-Options SAMEORIGIN, a strict-origin-when-cross-origin referrer policy, a
 * Permissions-Policy that denies the powerful features this app never uses, and HSTS on secure requests only.
 * HSTS deliberately omits includeSubDomains and preload because sibling subdomains are not all on HTTPS-only.
 *
 * The Content-Security-Policy is ENFORCED. Scripts run only from this site's own files: the pages carry no inline script and no
 * inline event handler, and nothing uses eval, so neither is allowed. Violations are reported to /csp-report.
 *
 * Dot.Charts' pages are STATIC files in the web docroot, not Laravel views, so PHP never sees those requests. The
 * docroot gets the same headers from frontend/security-headers.htaccess (spliced into the docroot .htaccess by
 * .github/workflows/deploy.yml). The two must say the same thing; SecurityHeadersTest compares them. Static pages cannot
 * carry a per-request nonce, which is why the rule is "no inline script at all" and a frontend test holds the pages to it.
 */
class SecurityHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);

        $headers = [
            'X-Content-Type-Options' => 'nosniff',
            'X-Frame-Options' => 'SAMEORIGIN',
            'Referrer-Policy' => 'strict-origin-when-cross-origin',
            'Permissions-Policy' => 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
            'Content-Security-Policy' => $this->policy(),
        ];

        $hsts = (int) config('security.hsts_seconds', 0);

        if ($request->isSecure() && $hsts > 0) {
            $headers['Strict-Transport-Security'] = 'max-age='.$hsts;
        }

        foreach ($headers as $name => $value) {
            if (! $response->headers->has($name)) {
                $response->headers->set($name, $value);
            }
        }

        return $response;
    }

    private function policy(): string
    {
        return implode('; ', [
            "default-src 'self'",
            "script-src 'self'",
            "script-src-attr 'none'",
            // fonts.googleapis.com / fonts.gstatic.com: only the Blade error pages' Material Symbols icon font. The app's own type (Roboto) is
            // self-hosted since R-52, so the frontend pages never ask Google for anything.
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' data: https://fonts.gstatic.com",
            // data: and blob: cover the chart screenshot preview (FileReader) on the analysis page.
            "img-src 'self' data: blob:",
            // The pages talk to this site's own /api only.
            "connect-src 'self'",
            "frame-ancestors 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            'report-uri /csp-report',
        ]);
    }
}
