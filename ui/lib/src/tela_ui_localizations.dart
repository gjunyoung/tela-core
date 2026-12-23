import 'package:flutter/widgets.dart';
import 'package:prism_ui/prism_ui.dart';

import 'tela_localizations.dart';

class TelaUiLocalizations implements UiLocalizations {
  const TelaUiLocalizations(this.locale);

  final Locale locale;

  static const LocalizationsDelegate<UiLocalizations> delegate =
      _TelaUiLocalizationsDelegate();

  String _t(String zh) => TelaStrings(locale).t(zh);

  @override
  String get back => _t('返回');

  @override
  String get cancel => _t('取消');

  @override
  String get clearSearch => _t('清除搜索');

  @override
  String get close => _t('关闭');

  @override
  String get copy => _t('复制');

  @override
  String get cut => _t('剪切');

  @override
  String get dialog => _t('对话框');

  @override
  String get hidePassword => _t('隐藏密码');

  @override
  String get more => _t('更多');

  @override
  String get noSearchResults => _t('没有搜索结果');

  @override
  String get paste => _t('粘贴');

  @override
  String get reset => _t('重置');

  @override
  String get select => _t('选择');

  @override
  String get search => _t('搜索');

  @override
  String get selectAll => _t('全选');

  @override
  String get showLess => _t('收起');

  @override
  String get showMore => _t('展开');

  @override
  String get showPassword => _t('显示密码');

  @override
  String get sort => _t('排序');

  @override
  String get submit => _t('提交');
}

class _TelaUiLocalizationsDelegate
    extends LocalizationsDelegate<UiLocalizations> {
  const _TelaUiLocalizationsDelegate();

  @override
  bool isSupported(Locale locale) =>
      locale.languageCode == 'zh' || locale.languageCode == 'en';

  @override
  Future<UiLocalizations> load(Locale locale) async =>
      TelaUiLocalizations(locale);

  @override
  bool shouldReload(_TelaUiLocalizationsDelegate old) => false;
}
