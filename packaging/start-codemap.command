#!/bin/bash
# Запуск CodeMap двойным щелчком в macOS: снимает пометку карантина и стартует программу.
cd "$(dirname "$0")" || exit 1
xattr -dr com.apple.quarantine . 2>/dev/null
chmod +x ./CodeMap 2>/dev/null
./CodeMap
echo
read -r -p "CodeMap остановлен. Нажмите Enter, чтобы закрыть окно."
