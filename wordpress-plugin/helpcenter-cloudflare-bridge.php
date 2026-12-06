<?php
/**
 * Plugin Name: HelpCenter Cloudflare Sign-in Bridge
 * Description: Securely hands an authenticated WordPress identity to the isolated HelpCenter Cloudflare portal.
 * Version: 0.1.0
 * Requires at least: 6.2
 * Requires PHP: 8.0
 * License: GPL-2.0-or-later
 */

if (!defined('ABSPATH')) {
    exit;
}

final class HC_Cloudflare_Support_Bridge {
    private const DEFAULT_WORKER_BASE = 'https://helpcenter-support-api-staging.mohan0.workers.dev';
    private const DEFAULT_AUDIENCE = 'helpcenter-support-api';
    private const ASSERTION_LIFETIME = 60;

    private const TARGETS = [
        'customer' => '/',
        'agent' => '/agent.html',
        'admin' => '/admin.html',
        'activate' => '/staff-activate.html',
    ];

    public static function boot(): void {
        add_shortcode('hc_support_portal', [self::class, 'shortcode']);
        add_action('admin_post_hc_support_portal', [self::class, 'handle_portal_request']);
        add_action('admin_post_nopriv_hc_support_portal', [self::class, 'handle_portal_request']);
        add_filter('allowed_redirect_hosts', [self::class, 'allowed_redirect_hosts']);
    }

    public static function allowed_redirect_hosts(array $hosts): array {
        $host = wp_parse_url(self::worker_base_url(), PHP_URL_HOST);
        if (is_string($host) && $host !== '') {
            $hosts[] = strtolower($host);
        }
        return array_values(array_unique($hosts));
    }

    public static function shortcode($attributes = []): string {
        $attributes = shortcode_atts([
            'target' => 'customer',
            'label' => 'Open HelpCenter',
            'class' => 'hc-support-portal-link',
            'invite' => '',
        ], is_array($attributes) ? $attributes : [], 'hc_support_portal');

        $target = sanitize_key((string) $attributes['target']);
        if (!isset(self::TARGETS[$target])) {
            return '';
        }

        $query = [
            'action' => 'hc_support_portal',
            'target' => $target,
        ];

        if ($target === 'activate') {
            $invite = (string) $attributes['invite'];
            if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/', $invite)) {
                return '';
            }
            $query['token'] = $invite;
        }

        $url = add_query_arg($query, admin_url('admin-post.php'));
        $nonce_action = self::nonce_action($target, $query['token'] ?? '');
        $url = wp_nonce_url($url, $nonce_action);

        $class = sanitize_html_class((string) $attributes['class']);
        $label = trim(wp_strip_all_tags((string) $attributes['label']));
        if ($label === '') {
            $label = 'Open HelpCenter';
        }

        return sprintf(
            '<a class="%1$s" href="%2$s">%3$s</a>',
            esc_attr($class),
            esc_url($url),
            esc_html($label)
        );
    }

    public static function handle_portal_request(): void {
        nocache_headers();
        header('Cache-Control: no-store, private, max-age=0');
        header('Pragma: no-cache');
        header('Referrer-Policy: no-referrer');

        if (!is_user_logged_in()) {
            auth_redirect();
            exit;
        }

        $target = isset($_GET['target']) ? sanitize_key(wp_unslash($_GET['target'])) : '';
        if (!isset(self::TARGETS[$target])) {
            wp_die(esc_html__('Invalid HelpCenter destination.', 'hc-cloudflare-support'), 400);
        }

        $invite = '';
        if ($target === 'activate') {
            $invite = isset($_GET['token']) ? (string) wp_unslash($_GET['token']) : '';
            if (!preg_match('/^[A-Za-z0-9_-]{40,64}$/', $invite)) {
                wp_die(esc_html__('The staff invitation link is invalid.', 'hc-cloudflare-support'), 400);
            }
        }

        check_admin_referer(self::nonce_action($target, $invite));

        $user = wp_get_current_user();
        if (!$user instanceof WP_User || !$user->exists() || (int) $user->ID < 1) {
            wp_die(esc_html__('A valid WordPress account is required.', 'hc-cloudflare-support'), 401);
        }

        $secret = defined('HC_SUPPORT_HMAC_SECRET') ? (string) HC_SUPPORT_HMAC_SECRET : '';
        if (strlen($secret) < 32) {
            wp_die(
                esc_html__('The HelpCenter sign-in bridge is not configured. Ask the site administrator to configure the server-side HMAC secret.', 'hc-cloudflare-support'),
                503
            );
        }

        try {
            $assertion = self::create_assertion($user, $secret);
        } catch (Throwable $error) {
            wp_die(
                esc_html__('A secure HelpCenter sign-in assertion could not be created. Please try again.', 'hc-cloudflare-support'),
                503
            );
        }

        $worker_base = self::worker_base_url();
        $path = self::TARGETS[$target];
        $destination = $worker_base . $path;

        if ($target === 'activate') {
            $destination = add_query_arg('token', $invite, $destination);
        }

        // The assertion is carried in a URL fragment: browsers do not send fragments
        // in HTTP requests or Referer headers. session-bootstrap.js removes it before
        // making the one-time exchange request.
        $fragment = 'hc_assertion=' . rawurlencode(wp_json_encode($assertion));
        $destination .= '#' . $fragment;

        wp_safe_redirect($destination, 302, 'HelpCenter Cloudflare Bridge');
        exit;
    }

    private static function create_assertion(WP_User $user, string $secret): array {
        $now = time();
        $email_verified = (bool) apply_filters('hc_support_email_verified', false, $user);
        $payload = [
            'iss' => self::issuer(),
            'aud' => self::audience(),
            'sub' => (string) $user->ID,
            'iat' => $now,
            'exp' => $now + self::ASSERTION_LIFETIME,
            'nonce' => self::base64url(random_bytes(32)),
            'email' => sanitize_email((string) $user->user_email),
            'email_verified' => $email_verified,
            'name' => sanitize_text_field((string) $user->display_name),
        ];

        $json = wp_json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (!is_string($json) || $json === '') {
            throw new RuntimeException('Could not encode the identity assertion.');
        }

        $encoded_payload = self::base64url($json);
        $signature = hash_hmac('sha256', $encoded_payload, $secret, true);

        return [
            'payload' => $encoded_payload,
            'signature' => self::base64url($signature),
        ];
    }

    private static function base64url(string $value): string {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private static function nonce_action(string $target, string $invite = ''): string {
        return 'hc_support_portal_' . $target . ($invite !== '' ? '_' . hash('sha256', $invite) : '');
    }

    private static function issuer(): string {
        if (defined('HC_SUPPORT_ASSERTION_ISSUER')) {
            $issuer = trim((string) HC_SUPPORT_ASSERTION_ISSUER);
        } else {
            $host = wp_parse_url(home_url('/'), PHP_URL_HOST);
            $host = is_string($host) ? strtolower($host) : '';
            $issuer = 'wordpress:' . $host;
        }

        if (!preg_match('/^wordpress:[a-z0-9.-]{1,253}$/', $issuer)) {
            throw new RuntimeException('The HelpCenter WordPress assertion issuer is invalid.');
        }
        return $issuer;
    }

    private static function audience(): string {
        $audience = defined('HC_SUPPORT_ASSERTION_AUDIENCE')
            ? trim((string) HC_SUPPORT_ASSERTION_AUDIENCE)
            : self::DEFAULT_AUDIENCE;
        if ($audience === '') {
            throw new RuntimeException('The HelpCenter WordPress assertion audience is invalid.');
        }
        return $audience;
    }

    private static function worker_base_url(): string {
        $configured = defined('HC_SUPPORT_WORKER_BASE_URL')
            ? (string) HC_SUPPORT_WORKER_BASE_URL
            : self::DEFAULT_WORKER_BASE;

        $configured = untrailingslashit(esc_url_raw($configured));
        $parts = wp_parse_url($configured);
        $host = isset($parts['host']) ? strtolower((string) $parts['host']) : '';
        $allowed_hosts = apply_filters('hc_support_worker_hosts', [
            'helpcenter-support-api-staging.mohan0.workers.dev',
        ]);

        if (
            !is_array($allowed_hosts) ||
            empty($parts['scheme']) || strtolower((string) $parts['scheme']) !== 'https' ||
            $host === '' || !in_array($host, array_map('strtolower', $allowed_hosts), true) ||
            isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
        ) {
            return self::DEFAULT_WORKER_BASE;
        }

        return $configured;
    }
}

HC_Cloudflare_Support_Bridge::boot();
