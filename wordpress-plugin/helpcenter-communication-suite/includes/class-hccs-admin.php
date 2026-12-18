<?php
if (!defined('ABSPATH')) {
    exit;
}

final class HCCS_Admin {
    public static function init(): void {
        add_action('admin_menu', array(__CLASS__, 'register_menu'));
        add_action('admin_init', array(__CLASS__, 'register_settings'));
    }

    public static function register_menu(): void {
        add_menu_page(
            __('Communication Suite', 'helpcenter-communication-suite'),
            __('Communication Suite', 'helpcenter-communication-suite'),
            'hccs_manage_email',
            'hccs-dashboard',
            array(__CLASS__, 'render_dashboard'),
            'dashicons-email-alt2',
            57
        );
        add_submenu_page('hccs-dashboard', __('Overview', 'helpcenter-communication-suite'), __('Overview', 'helpcenter-communication-suite'), 'hccs_manage_email', 'hccs-dashboard', array(__CLASS__, 'render_dashboard'));
        add_submenu_page('hccs-dashboard', __('Email Accounts', 'helpcenter-communication-suite'), __('Email Accounts', 'helpcenter-communication-suite'), 'hccs_manage_email', 'hccs-inboxes', array(__CLASS__, 'render_inboxes'));
        add_submenu_page('hccs-dashboard', __('Teams & Routing', 'helpcenter-communication-suite'), __('Teams & Routing', 'helpcenter-communication-suite'), 'hccs_manage_teams', 'hccs-routing', array(__CLASS__, 'render_routing'));
        add_submenu_page('hccs-dashboard', __('Integration', 'helpcenter-communication-suite'), __('Integration', 'helpcenter-communication-suite'), 'manage_options', 'hccs-integration', array(__CLASS__, 'render_integration'));
    }

    public static function register_settings(): void {
        register_setting('hccs_settings_group', 'hccs_settings', array(
            'type' => 'array',
            'sanitize_callback' => array(__CLASS__, 'sanitize_settings'),
            'default' => array(),
        ));
    }

    public static function sanitize_settings($input): array {
        $input = is_array($input) ? $input : array();
        return array(
            'api_base_url' => esc_url_raw($input['api_base_url'] ?? ''),
            'inbound_mode' => 'cloudflare_worker',
            'outbound_mode' => 'smtp2go',
            // Provisioning is deliberately not enabled by a settings save.
            'provisioning_enabled' => '0',
        );
    }

    private static function page_header(string $title, string $description): void {
        echo '<div class="wrap"><h1>' . esc_html($title) . '</h1><p>' . esc_html($description) . '</p>';
    }

    public static function render_dashboard(): void {
        if (!current_user_can('hccs_manage_email')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        global $wpdb;
        $p = $wpdb->prefix . 'hccs_';
        $counts = array(
            'inboxes' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}inboxes"),
            'teams' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}teams"),
            'threads' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}threads"),
        );
        self::page_header(__('Communication Suite', 'helpcenter-communication-suite'), __('Independent email operations and internal communications. Existing HelpCenter tickets and live chat remain separate.', 'helpcenter-communication-suite'));
        echo '<div class="notice notice-info"><p>' . esc_html__('Foundation installed. Configure the integration and email inboxes before enabling inbound processing.', 'helpcenter-communication-suite') . '</p></div>';
        echo '<div style="display:flex;gap:16px;flex-wrap:wrap">';
        foreach (array('inboxes' => __('Email inboxes', 'helpcenter-communication-suite'), 'teams' => __('Teams', 'helpcenter-communication-suite'), 'threads' => __('Email threads', 'helpcenter-communication-suite')) as $key => $label) {
            echo '<div class="card" style="min-width:180px;padding:16px"><h2 style="margin-top:0">' . esc_html($label) . '</h2><strong style="font-size:28px">' . esc_html((string) $counts[$key]) . '</strong></div>';
        }
        echo '</div></div>';
    }

    public static function render_inboxes(): void {
        if (!current_user_can('hccs_manage_email')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        self::page_header(__('Email Accounts', 'helpcenter-communication-suite'), __('Company addresses are configured here. Sending-only addresses such as noreply must have receiving disabled.', 'helpcenter-communication-suite'));
        echo '<div class="notice notice-warning"><p>' . esc_html__('Inbox CRUD and provider verification are the next implementation slice. No MX or DNS records are changed by this page.', 'helpcenter-communication-suite') . '</p></div></div>';
    }

    public static function render_routing(): void {
        if (!current_user_can('hccs_manage_teams')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        self::page_header(__('Teams & Routing', 'helpcenter-communication-suite'), __('Configure team-specific routes or shared agent pools with automatic round-robin assignment.', 'helpcenter-communication-suite'));
        echo '<div class="notice notice-info"><p>' . esc_html__('Team management, agent eligibility and automatic assignment controls are being implemented in the next slice.', 'helpcenter-communication-suite') . '</p></div></div>';
    }

    public static function render_integration(): void {
        if (!current_user_can('manage_options')) {
            wp_die(esc_html__('You do not have permission to access this page.', 'helpcenter-communication-suite'));
        }
        $settings = get_option('hccs_settings', array());
        self::page_header(__('Cloudflare & Email Integration', 'helpcenter-communication-suite'), __('Connect the isolated email service to Cloudflare Workers, D1, R2, Queues and SMTP2GO.', 'helpcenter-communication-suite'));
        echo '<form method="post" action="options.php">';
        settings_fields('hccs_settings_group');
        echo '<table class="form-table"><tr><th><label for="hccs-api-base-url">' . esc_html__('Communication API URL', 'helpcenter-communication-suite') . '</label></th><td><input class="regular-text" type="url" id="hccs-api-base-url" name="hccs_settings[api_base_url]" value="' . esc_attr($settings['api_base_url'] ?? '') . '" placeholder="https://communication-api.example.workers.dev"><p class="description">' . esc_html__('The dedicated Communication Suite Worker endpoint. Do not point this at the existing HelpCenter ticket API.', 'helpcenter-communication-suite') . '</p></td></tr></table>';
        submit_button(__('Save integration endpoint', 'helpcenter-communication-suite'));
        echo '</form></div>';
    }
}
