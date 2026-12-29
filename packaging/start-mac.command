#!/bin/bash
set -e
directory="$(cd "$(dirname "$0")" && pwd)"
exec "$directory/runtime/oct-backend"
