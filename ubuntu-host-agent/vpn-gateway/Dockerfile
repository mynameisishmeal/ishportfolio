FROM expressvpn-italy:14.3.1

COPY vpn-gw-entrypoint.sh /usr/local/sbin/vpn-gw-entrypoint
RUN chmod 755 /usr/local/sbin/vpn-gw-entrypoint

ENTRYPOINT ["/usr/local/sbin/vpn-gw-entrypoint"]
