<?php
if (!defined('ABSPATH')) {
    exit;
}

final class HCCS_REST {
    public static function init(): void {
        add_action('rest_api_init', array(__CLASS__, 'register_routes'));
    }

    public static function register_routes(): void {
        register_rest_route('hccs/v1', '/health', array(
            'methods' => WP_REST_Server::READABLE,
            'callback' => array(__CLASS__, 'health'),
            'permission_callback' => '__return_true',
        ));
        register_rest_route('hccs/v1', '/admin/summary', array(
            'methods' => WP_REST_Server::READABLE,
            'callback' => array(__CLASS__, 'summary'),
            'permission_callback' => static function (): bool {
                return current_user_can('hccs_manage_email');
            },
        ));
    }

    public static function health(): WP_REST_Response {
        return new WP_REST_Response(array(
            'service' => 'helpcenter-communication-suite-wordpress-bridge',
            'plugin_version' => HCCS_VERSION,
            'status' => 'installed',
        ), 200);
    }

    public static function summary(): WP_REST_Response {
        global $wpdb;
        $p = $wpdb->prefix . 'hccs_';
        return new WP_REST_Response(array(
            'inboxes' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}inboxes"),
            'teams' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}teams"),
            'threads' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$p}threads"),
        ), 200);
    }
}
