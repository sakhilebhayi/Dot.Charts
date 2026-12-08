<?php

namespace Tests\Feature;

use Tests\TestCase;

/** The legal pages are static files; the addresses people guess lead to them. */
class LegalRedirectsTest extends TestCase
{
    public function test_the_usual_addresses_lead_to_the_static_pages(): void
    {
        $this->get('/privacy')->assertRedirect('/privacy.html');
        $this->get('/privacy-policy')->assertRedirect('/privacy.html');
        $this->get('/terms')->assertRedirect('/terms.html');
        $this->get('/terms-of-service')->assertRedirect('/terms.html');
    }
}
