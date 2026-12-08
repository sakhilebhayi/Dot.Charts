<?php

namespace Tests\Feature;

use Tests\TestCase;

/** Signing in and creating an account happen on InfoDot; the addresses people type lead to the hand-over page. */
class SignInRedirectsTest extends TestCase
{
    public function test_the_usual_addresses_lead_to_the_hand_over_page(): void
    {
        $this->get('/login')->assertRedirect('/login.html');
        $this->get('/register')->assertRedirect('/login.html?screen=register');
        $this->get('/register.html')->assertRedirect('/login.html?screen=register');
    }

    public function test_charts_has_no_register_page_of_its_own(): void
    {
        $this->assertFileDoesNotExist(base_path('../frontend/register.html'));
        $this->assertStringNotContainsString('register.html', file_get_contents(base_path('../frontend/vite.config.js')));
    }
}
